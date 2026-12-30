#!/usr/bin/env node
'use strict';
const {inspect,requireThat,compareAudio,stamp}=require('../lib/media.cjs');
const {verifyManifest,checkProxy}=require('../lib/verify.cjs');
const {mapRange}=require('../lib/map-range.cjs');
async function main(){
 const [command,...args]=process.argv.slice(2);
 let result;
 if(command==='inspect'&&args.length===1)result=(await inspect(args[0])).report;
 else if(command==='map'&&args.length===4){const [file,rate,from,to]=args;const v=(await inspect(file)).report.video;requireThat(v?.clock,'Frame mapping requires a video stream');result={rate,from:Number(from),to:Number(to),frames:mapRange(v.clock,Number(from),Number(to),rate)};}
 else if(command==='audio'&&(args.length===2||args.length===3)){
  const [ref,render,flag]=args;requireThat(!flag||flag==='--timeline-zero','Unknown audio alignment flag');
  const a=await inspect(ref),b=await inspect(render);
  const audio=await compareAudio(a,b,flag==='--timeline-zero'?'timeline-zero':undefined);
  requireThat(await stamp(a.path)===a.stamp&&await stamp(b.path)===b.stamp,'Audio inputs changed');
  result={schemaVersion:1,status:audio.status==='PASS'?'PASS_AUDIO_ONLY':audio.status==='FAIL'?'FAIL':'REVIEW',audio,referenceSha256:a.report.sha256,renderSha256:b.report.sha256,scope:'Audio-only PCM equality and relative track start; no picture proof.'};
 }
 else if(command==='proxy'&&args.length===2)result=await checkProxy(...args);
 else if(command==='verify'&&args.length===2)result=await verifyManifest(...args);
 else if(command==='--help'||command==='help'||!command){
  console.log('FrameProof Conform v0.1.1\n  inspect <media>\n  map <media> <fps-rational> <from> <to>\n  audio <reference.wav> <render> --timeline-zero\n  proxy <original> <proxy>\n  verify <manifest.json> <render>\nReports JSON. Exit 0 scoped pass; 1 failure; 2 review/unknown. No writes to inputs.');return;
 }else throw Error('Invalid arguments; use --help');
 console.log(JSON.stringify(result,null,2));
 if(result.status==='FAIL')process.exitCode=1;
 else if(result.status==='REVIEW')process.exitCode=2;
}
main().catch(e=>{console.error(JSON.stringify({status:'ERROR',message:e.message}));process.exitCode=1;});
