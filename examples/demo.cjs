'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const cli=path.join(__dirname,'../bin/frameproof.cjs');
const out=path.resolve(process.argv[2]||'example-run');
if(fs.existsSync(out))throw Error('Choose a new output folder; will not overwrite');
fs.mkdirSync(out,{recursive:true});
const ff=(args,input)=>execFileSync(process.env.FRAMEPROOF_FFMPEG||'ffmpeg',['-nostdin','-v','error','-n',...args],{input,stdio:['pipe','pipe','pipe']});
const source=Array.from({length:60},(_,i)=>{const data=Buffer.alloc(64*36);let seed=(i+11)*15731;
 for(let j=0;j<data.length;j++){if(j%8===0)seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[j]=32+((seed>>>24)%192);}return data;});
function video(name,frames,rate){
 const file=path.join(out,name);
 ff(['-f','rawvideo','-pix_fmt','gray','-s','64x36','-r',rate,'-i','pipe:0','-c:v','ffv1',file],Buffer.concat(frames));
 return file;
}
function command(args,expected=0){
 const r=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
 if(r.status!==expected)throw Error(r.stdout+'\n'+r.stderr);
 return JSON.parse(r.stdout);
}
const src=video('source-60.nut',source,'60');
const plan=command(['map',src,'24/1','0','24']);
const info=command(['inspect',src]);
const matched=video('expected-24.nut',plan.frames.map(i=>source[i]),'24');
const shifted=video('wrong-frame-24.nut',plan.frames.map(i=>source[Math.min(i+1,59)]),'24');
const m={schemaVersion:1,rate:'24/1',assets:{A:{file:path.basename(src),sha256:info.sha256}},clips:[{asset:'A',from:0,to:24,at:0}]};
const planFile=path.join(out,'manifest.json');fs.writeFileSync(planFile,JSON.stringify(m,null,2));
const save=(name,obj)=>fs.writeFileSync(path.join(out,name),JSON.stringify(obj,null,2)+'\n');
save('source-report.json',info);
save('pass-report.json',command(['verify',planFile,matched]));
save('fault-report.json',command(['verify',planFile,shifted],1));
console.log('Demo reports created: pass-report.json / fault-report.json (synthetic clips, no audio).');
