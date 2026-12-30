'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {mapRange,ratio}=require('./map-range.cjs');
const {inspect,decodeFrames,compareAudio,stamp,requireThat}=require('./media.cjs');
function mae(a,b){let total=0;for(let i=0;i<a.length;i++)total+=Math.abs(a[i]-b[i]);return total/a.length;}
function classify(actual, expected, candidates, threshold=5) {
 const error=mae(actual,expected.buffer);
 const others=candidates.filter(x=>x.index!==expected.index).map(x=>({index:x.index,err:mae(actual,x.buffer)})).sort((a,b)=>a.err-b.err);
 const better=others[0];
 if(better&&better.err+0.5<error) return {status:'WRONG_NEIGHBOR',mae:error,neighbor:better.index,neighborMae:better.err};
 if(error>threshold) return {status:'MISMATCH',mae:error};
 if(better&&Math.abs(better.err-error)<=0.5) return {status:'AMBIGUOUS',mae:error,neighbor:better.index};
 return {status:'MATCH',mae:error};
}
function outputCadence(clock,rate){
 const [fps,div]=ratio(rate),[num,den]=clock.timeBase;
 const stepNum=BigInt(den)*BigInt(div), stepDen=BigInt(num)*BigInt(fps);
 // Check cumulative boundaries against the rational grid within one native tick.
 let sum=0n,n=0n;
 for(const [count,step] of clock.runs){
  for(let j=0;j<count;j++){
   sum+=BigInt(step);n++;
   const e=sum*stepDen-n*stepNum;
   if(e>stepDen||e< -stepDen)return false;
  }
 }
 return true;
}
function clocksCorrespond(a,b){
 if(a.frames!==b.frames)return false;
 const [an,ad]=a.timeBase.map(BigInt),[bn,bd]=b.timeBase.map(BigInt);
 const maxTick=an*bd>bn*ad?an*bd:bn*ad;
 let ai=0,bi=0,ac=a.runs[0][0],bc=b.runs[0][0],at=0n,bt=0n;
 for(let i=0;i<a.frames;i++){
  at+=BigInt(a.runs[ai][1]);bt+=BigInt(b.runs[bi][1]);
  const diff=at*an*bd-bt*bn*ad;
  if(diff>maxTick||diff< -maxTick)return false;
  if(--ac===0&&i<a.frames-1){ai++;ac=a.runs[ai][0];}
  if(--bc===0&&i<b.frames-1){bi++;bc=b.runs[bi][0];}
 }
 return true;
}
async function verifyManifest(manifestFile,renderFile) {
 const root=path.dirname(path.resolve(manifestFile));
 const m=JSON.parse(await fs.readFile(manifestFile,'utf8'));
 requireThat(m.schemaVersion===1&&m.rate&&m.assets&&Array.isArray(m.clips)&&m.clips.length,'Invalid manifest');
 ratio(m.rate);
 const threshold=m.thumbnailMaeThreshold??5;
 requireThat(Number.isFinite(threshold)&&threshold>=0&&threshold<=20,'Invalid thumbnail threshold');
 const sources=new Map(),wanted=new Map(),expect=[];
 for(const clip of m.clips){
  requireThat(typeof clip.asset==='string'&&Object.hasOwn(m.assets,clip.asset),'Unknown asset ID');
  const asset=m.assets[clip.asset];
  requireThat(typeof asset.file==='string'&&/^[a-f0-9]{64}$/.test(asset.sha256),'Asset requires file and SHA-256');
  let s=sources.get(clip.asset);
  if(!s){
   s=await inspect(path.resolve(root,asset.file));
   requireThat(s.report.video?.clock,'Visual source must contain one playable video stream');
   requireThat(s.report.sha256===asset.sha256,'Source identity mismatch');
   sources.set(clip.asset,s);wanted.set(clip.asset,new Set());
  }
  requireThat(clip.at===expect.length,'Noncontiguous or overlapping timeline placement');
  const frames=mapRange(s.report.video.clock,clip.from,clip.to,m.rate);
  for(const f of frames){
   expect.push({asset:clip.asset,index:f});
   for(let k=Math.max(0,f-3);k<=Math.min(s.report.video.clock.frames-1,f+3);k++)wanted.get(clip.asset).add(k);
  }
 }
 const render=await inspect(renderFile);
 requireThat(render.report.video?.clock,'Render must contain one playable video stream');
 const cases=new Map();
 for(const [id,s] of sources){
  const frames=new Map(),want=wanted.get(id);
  const count=await decodeFrames(s.path,s.report.video.stream,(i,b)=>{if(want.has(i))frames.set(i,Buffer.from(b));});
  requireThat(count===s.report.video.clock.frames&&frames.size===want.size,'Source decode count mismatches its index');
  cases.set(id,frames);
 }
 const failures=[],counts={MATCH:0,MISMATCH:0,WRONG_NEIGHBOR:0,AMBIGUOUS:0,EXTRA:0,MISSING:0};
 const decoded=await decodeFrames(render.path,render.report.video.stream,(i,b)=>{
  if(i>=expect.length){counts.EXTRA++;if(failures.length<100)failures.push({outputFrame:i,status:'EXTRA'});return;}
  const e=expect[i],frames=cases.get(e.asset),expected={index:e.index,buffer:frames.get(e.index)};
  const near=[];
  for(let k=e.index-3;k<=e.index+3;k++)if(frames.has(k))near.push({index:k,buffer:frames.get(k)});
  const result=classify(b,expected,near,threshold);counts[result.status]++;
  if(result.status!=='MATCH'&&failures.length<100)failures.push({outputFrame:i,asset:e.asset,expectedSourceFrame:e.index,...result});
 });
 if(decoded<expect.length){counts.MISSING=expect.length-decoded;if(failures.length<100)failures.push({outputFrame:decoded,status:'MISSING',count:counts.MISSING});}
 const cadence=outputCadence(render.report.video.clock,m.rate);
 requireThat(await stamp(render.path)===render.stamp,'Render changed during verification');
 for(const s of sources.values())requireThat(await stamp(s.path)===s.stamp,'Source changed during verification');
 let audio={status:'NOT_REQUESTED',reason:'No audio comparison reference provided'};
 if(m.audioReference){
  const a=await inspect(path.resolve(root,m.audioReference.file));
  requireThat(a.report.sha256===m.audioReference.sha256,'Audio reference identity mismatch');
  audio=await compareAudio(a,render,m.audioReference.alignment);
  requireThat(await stamp(a.path)===a.stamp&&await stamp(render.path)===render.stamp,'Audio inputs changed');
 }
 const hard=counts.MISMATCH+counts.WRONG_NEIGHBOR+counts.EXTRA+counts.MISSING;
 const indexWarnings=[...sources.values()].some(s=>s.report.warnings.length)||render.report.warnings.length>0;
 const visualStatus=decoded!==render.report.video.clock.frames||!cadence||hard?'FAIL':counts.AMBIGUOUS||indexWarnings?'REVIEW':'PASS_THUMBNAIL_EVIDENCE';
 const status=visualStatus==='FAIL'||audio.status==='FAIL'?'FAIL':visualStatus==='REVIEW'||audio.status==='REVIEW'?'REVIEW':audio.status==='PASS'?'PASS_SCOPED':'PASS_VIDEO_ONLY';
 return {schemaVersion:1,status,visualStatus,rate:m.rate,expectedFrames:expect.length,decodedFrames:decoded,outputCadenceVerified:cadence,threshold,indexWarnings,counts,findings:failures,findingsTruncated:Object.values(counts).slice(1).reduce((a,b)=>a+b,0)>failures.length,
  audio,scope:'64x36 luma correspondence with ±3 neighboring source frames; not full-resolution color/creative QC',
  sources:[...sources.entries()].map(([asset,s])=>({asset,sha256:s.report.sha256,frames:s.report.video.clock.frames})),
  render:{sha256:render.report.sha256,frames:render.report.video.clock.frames}};
}
async function checkProxy(original,proxy,threshold=5){
 const a=await inspect(original),b=await inspect(proxy),source=[];
 requireThat(a.report.video?.clock&&b.report.video?.clock,'Proxy comparison requires video in both inputs');
 await decodeFrames(a.path,a.report.video.stream,(i,f)=>source[i]=Buffer.from(f));
 const counts={MATCH:0,MISMATCH:0,WRONG_NEIGHBOR:0,AMBIGUOUS:0,EXTRA:0,MISSING:0};
 const decoded=await decodeFrames(b.path,b.report.video.stream,(i,f)=>{
  if(!source[i])counts.EXTRA++;
  else{
   const near=source.slice(Math.max(0,i-3),i+4).map((buf,j)=>({index:Math.max(0,i-3)+j,buffer:buf}));
   counts[classify(f,{index:i,buffer:source[i]},near,threshold).status]++;
  }
 });
 counts.MISSING=Math.max(0,source.length-decoded);
 requireThat(await stamp(a.path)===a.stamp&&await stamp(b.path)===b.stamp,'Media changed');
 const hard=counts.MISMATCH+counts.WRONG_NEIGHBOR+counts.EXTRA+counts.MISSING;
 const clockMatch=clocksCorrespond(a.report.video.clock,b.report.video.clock);
 return {schemaVersion:1,status:hard||!clockMatch||source.length!==a.report.video.clock.frames||decoded!==b.report.video.clock.frames?'FAIL':counts.AMBIGUOUS||a.report.warnings.length||b.report.warnings.length?'REVIEW':'PASS_THUMBNAIL_EVIDENCE',clockMatch,counts,originalSha256:a.report.sha256,proxySha256:b.report.sha256,originalFrames:source.length,proxyFrames:decoded,scope:'Luma frame identity/order and relative clock correspondence; not a cryptographic proxy provenance or audio proof'};
}
module.exports={verifyManifest,checkProxy,classify,outputCadence,clocksCorrespond};
