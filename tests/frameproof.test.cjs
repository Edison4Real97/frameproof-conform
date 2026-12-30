'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {clockFromFrames,inspect}=require('../lib/media.cjs');
const {mapRange}=require('../lib/map-range.cjs');
const {frameAt}=require('../lib/frame-at.cjs');
const {fingerprint}=require('../lib/fingerprint.cjs');
const {classify,outputCadence,clocksCorrespond}=require('../lib/verify.cjs');
const CLI=path.join(__dirname,'../bin/frameproof.cjs');
const w=64,h=36;
function ff(args,input){return execFileSync(process.env.FRAMEPROOF_FFMPEG||'ffmpeg',['-nostdin','-v','error','-y',...args],{input,stdio:['pipe','pipe','pipe']});}
function cli(args,code=0){const r=spawnSync(process.execPath,[CLI,...args],{encoding:'utf8'});assert((Array.isArray(code)?code:[code]).includes(r.status),r.stdout+'\n'+r.stderr);return JSON.parse(r.stdout||r.stderr);}
function sequence(n){return Array.from({length:n},(_,i)=>{
 const buf=Buffer.alloc(w*h);
 let seed=(i+11)*15731;
 for(let j=0;j<buf.length;j++){if(j%8===0)seed=(Math.imul(seed,1664525)+1013904223)>>>0;buf[j]=32+((seed>>>24)%192);}
 return buf;
});}
function pcm(samples,channels=2){const b=Buffer.alloc(samples*channels*2);for(let i=0;i<samples;i++){
 for(let c=0;c<channels;c++){let x=((i*97+c*521)%3072)-1536;b.writeInt16LE(x,2*(i*channels+c));}
}return b;}
function render(dir,name,frames,rate,channels=0){
 const dest=path.join(dir,name+(channels?'.mov':'.nut'));
 if(!channels)ff(['-f','rawvideo','-pixel_format','gray','-video_size','64x36','-framerate',rate,'-i','pipe:0','-c:v','ffv1',dest],Buffer.concat(frames));
 else{
  const v=render(dir,name+'-silent',frames,rate),a=path.join(dir,name+'.pcm');fs.writeFileSync(a,pcm(48000,channels));
  ff(['-i',v,'-f','s16le','-ar','48000','-ac',String(channels),'-channel_layout',channels===1?'mono':'stereo','-i',a,'-map','0:v','-map','1:a','-c:v','png','-pix_fmt','gray','-c:a','pcm_s24le',dest]);
 }return dest;
}
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'frameproof-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
function build(dir,source,rate,frames,ref){const info=cli(['inspect',source]);const m={schemaVersion:1,rate,assets:{A:{file:path.basename(source),sha256:info.sha256}},clips:[{asset:'A',from:0,to:frames,at:0}]};
 if(ref)m.audioReference={file:path.basename(ref),sha256:cli(['inspect',ref]).sha256};
 const p=path.join(dir,'manifest.json');fs.writeFileSync(p,JSON.stringify(m));return {p,m,info};}
test('signed rational frame positions, fractional rate and edge ties',()=>{
 assert.equal(frameAt(-1001,'1/60000','60000/1001'),-1n);
 const clock={timeBase:[1,60000],origin:1001,frames:5,end:6006,runs:[[5,1001]]};
 assert.deepEqual(mapRange(clock,0,2,'24/1'),[1,3]);
 assert.deepEqual(mapRange(clock,1,2,'24/1'),[3]);
 assert.throws(()=>mapRange(clock,0,3,'24/1'));
});
test('decoded VFR, negative start, omitted last duration and invalid timestamps',()=>{
 const f=[{best_effort_timestamp:-2,duration:1},{best_effort_timestamp:-1,duration:3},{best_effort_timestamp:2,duration:2}];
 const x=clockFromFrames(f,{time_base:'1/24'});
 assert.equal(x.timing,'variable-display-intervals');
 assert.deepEqual(x.clock,{timeBase:[1,24],origin:-2,frames:3,end:4,runs:[[1,1],[1,3],[1,2]]});
 assert.deepEqual(mapRange(x.clock,0,6,'24/1'),[0,1,1,1,2,2]);
 assert.throws(()=>clockFromFrames([{best_effort_timestamp:0},{best_effort_timestamp:0,duration:1}],{time_base:'1/24'}));
 assert.throws(()=>clockFromFrames([{best_effort_timestamp:0}],{time_base:'1/24'}));
 assert.equal(clockFromFrames([{best_effort_timestamp:0}],{time_base:'1/24',start_pts:0,duration_ts:1}).finalFrom,'declared-stream-end');
});
test('proxy repeated and ambiguous frame classification',()=>{
 const a=Buffer.alloc(w*h,17),b=Buffer.alloc(w*h,90);
 assert.equal(classify(a,{index:0,buffer:a},[{index:0,buffer:a},{index:1,buffer:a}]).status,'AMBIGUOUS');
 assert.equal(classify(b,{index:0,buffer:a},[{index:0,buffer:a},{index:1,buffer:b}]).status,'WRONG_NEIGHBOR');
});
test('native CLI: CFR source -> 24fps, exact stereo proof, shifted/drop/extra frames, wrong bytes, proxy checks',async t=>{
 const d=temp(t),all=sequence(60),source=render(d,'source',all,'60');
 const ix=cli(['inspect',source]);
 assert.equal(ix.video.clock.frames,60);
 assert.equal(ix.video.timing,'constant-display-intervals');
 assert(!JSON.stringify(ix).includes(d));
 const order=mapRange(ix.video.clock,0,24,'24/1');
 assert.equal(order.length,24);
 const expected=order.map(i=>all[i]);
 const correct=render(d,'correct',expected,'24',2);
 const {p,m}=build(d,source,'24/1',24,correct);
 const pass=cli(['verify',p,correct]);assert.equal(pass.status,'PASS_SCOPED');assert.equal(pass.counts.MATCH,24);assert.equal(pass.audio.tracks[0].pcmMatch,true);
 assert(!JSON.stringify(pass).includes(d));
 const shifted=render(d,'shifted',order.map(i=>all[Math.min(59,i+1)]),'24',2);const bad=cli(['verify',p,shifted],1);assert.equal(bad.counts.WRONG_NEIGHBOR,24);
 const missing=render(d,'missing',expected.slice(0,-1),'24',2);assert.equal(cli(['verify',p,missing],1).counts.MISSING,1);
 const extra=render(d,'extra',[...expected,all[59]],'24',2);assert.equal(cli(['verify',p,extra],1).counts.EXTRA,1);
 const mono=render(d,'mono',expected,'24',1);const audio=cli(['verify',p,mono],1);assert.equal(audio.visualStatus,'PASS_THUMBNAIL_EVIDENCE');assert.equal(audio.audio.status,'FAIL');
 const silent=render(d,'silent',expected,'24');assert.equal(cli(['verify',p,silent],1).audio.reason,'audio-stream-count');
 const renamed=path.join(d,'renamed.nut');fs.copyFileSync(source,renamed);
 assert.equal((await fingerprint(renamed)).sha256,ix.sha256);
 assert.equal(cli(['proxy',source,renamed]).status,'PASS_THUMBNAIL_EVIDENCE');
 const slow=render(d,'slow-proxy',all,'30');assert.equal(cli(['proxy',source,slow],1).clockMatch,false);
 const wrong=render(d,'bad-proxy',all.map((_,i)=>all[(i+1)%60]),'60');
 assert.equal(cli(['proxy',source,wrong],1).status,'FAIL');
 m.assets.A.file=path.basename(wrong);fs.writeFileSync(p,JSON.stringify(m));
 assert.match(cli(['verify',p,correct],1).message,/identity mismatch/);
});
test('actual VFR decoding with B frames and safe missing end behavior',t=>{
 const d=temp(t),v=path.join(d,'vfr.mp4');
 ff(['-f','lavfi','-i','testsrc2=size=64x36:rate=10:duration=1','-vf','setpts=PTS+floor(N/2)','-fps_mode','vfr','-c:v','libx264','-crf','0','-video_track_timescale','10000',v]);
 // FFmpeg muxers differ in whether they count the last B-frame in nb_frames.
 // Test decoded presentation evidence plus warning policy, rather than one muxer's header.
 const r=cli(['inspect',v],[0,2]);assert.equal(r.video.timing,'variable-display-intervals');
 assert.equal(r.video.clock.frames,10);assert.equal(r.video.clock.origin,0);
 assert.deepEqual(r.video.clock.timeBase,[1,10000]);
 assert.deepEqual(r.video.clock.runs.flatMap(([n,d])=>Array(n).fill(d)),[1000,2000,1000,2000,1000,2000,1000,2000,1000,1000]);
 assert.equal(r.video.clock.end,14000);
 const headerMismatch=r.video.declaredFrames!==null&&r.video.declaredFrames!==r.video.clock.frames;
 assert.equal(r.warnings.includes('declared-frame-count-differs-from-decode'),headerMismatch);
 assert.equal(r.status,r.warnings.length?'REVIEW':'INDEXED');
 const nut=path.join(d,'vfr.nut');
 ff(['-f','lavfi','-i','testsrc2=size=64x36:rate=10:duration=1','-vf','setpts=PTS+floor(N/2)','-fps_mode','vfr','-c:v','ffv1',nut]);
 const probe=JSON.parse(execFileSync(process.env.FRAMEPROOF_FFPROBE||'ffprobe',
  ['-v','error','-select_streams','v:0','-show_frames','-show_streams','-of','json',nut],{encoding:'utf8'}));
 const last=probe.frames.at(-1),stream=probe.streams[0];
 const duration=Number(last.duration??last.pkt_duration),declaredEnd=Number(stream.start_pts)+Number(stream.duration_ts);
 const supported=duration>0||(Number.isFinite(declaredEnd)&&declaredEnd>Number(last.best_effort_timestamp));
 if(supported){
  const n=cli(['inspect',nut],[0,2]);assert.equal(n.video.clock.frames,10);
  assert.equal(n.video.clock.end,duration>0?Number(last.best_effort_timestamp)+duration:declaredEnd);
  assert.equal(n.video.finalFrom,duration>0?'decoded-frame-duration':'declared-stream-end');
  if(!(duration>0))assert(n.warnings.includes('final-end-from-stream-metadata'));
 }else assert.match(cli(['inspect',nut],1).message,/exclusive end/);
 // Deterministic rejection independent of which FFmpeg version emits duration.
 assert.throws(()=>clockFromFrames([{best_effort_timestamp:0},{best_effort_timestamp:1}],{time_base:'1/1000'}),/exclusive end/);
});
test('PCM WAV timeline-zero reference: exact stereo, wrong hash, wrong sample count, wrong channels, absent alignment and video-only scope',t=>{
 const d=temp(t),all=sequence(60),source=render(d,'source',all,'60');
 const ix=cli(['inspect',source]),order=mapRange(ix.video.clock,0,24,'24/1'),correct=render(d,'correct',order.map(i=>all[i]),'24',2);
 const makeWav=(name,audio,channels)=>{
  const wav=path.join(d,name+'.wav');
  ff(['-f','s16le','-ar','48000','-ac',String(channels),'-i','pipe:0','-c:a','pcm_s24le',wav],audio);
  return wav;
 };
 const ref=makeWav('reference',pcm(48000,2),2),r=cli(['inspect',ref]);
 assert.equal(r.kind,'PCM_WAV_REFERENCE');assert.equal(r.video,null);assert.equal(r.audio[0].channels,2);
 const {p,m}=build(d,source,'24/1',24);
 const use=(f,alignment='timeline-zero')=>{m.audioReference={file:path.basename(f),sha256:cli(['inspect',f]).sha256,alignment};fs.writeFileSync(p,JSON.stringify(m));};
 use(ref);const sound=cli(['audio',ref,correct,'--timeline-zero']);assert.equal(sound.status,'PASS_AUDIO_ONLY');assert.equal(sound.audio.tracks[0].pcmMatch,true);
 const result=cli(['verify',p,correct]);assert.equal(result.status,'PASS_SCOPED');assert.equal(result.audio.alignment,'declared-timeline-zero');assert.equal(result.audio.tracks[0].observed.samples,48000);
 assert.match(cli(['audio',ref,correct],1).message,/explicit/);
 delete m.audioReference.alignment;fs.writeFileSync(p,JSON.stringify(m));assert.match(cli(['verify',p,correct],1).message,/explicit/);
 use(ref);m.audioReference.sha256='0'.repeat(64);fs.writeFileSync(p,JSON.stringify(m));assert.match(cli(['verify',p,correct],1).message,/Audio reference identity mismatch/);
 use(makeWav('short',pcm(47999,2),2));assert.equal(cli(['verify',p,correct],1).audio.status,'FAIL');
 use(makeWav('mono',pcm(48000,1),1));assert.equal(cli(['verify',p,correct],1).audio.status,'FAIL');
 const wrong=pcm(48000,2);wrong.writeInt16LE(3111,2);use(makeWav('different',wrong,2));assert.equal(cli(['verify',p,correct],1).audio.tracks[0].pcmMatch,false);
 use(ref);const silent=render(d,'silent',order.map(i=>all[i]),'24');assert.equal(cli(['verify',p,silent],1).audio.reason,'audio-stream-count');
 const delayed=path.join(d,'delayed.mov');
 ff(['-i',correct,'-itsoffset','0.05','-i',ref,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','pcm_s24le',delayed]);
 const delay=cli(['audio',ref,delayed,'--timeline-zero'],1);
 assert.equal(delay.audio.tracks[0].startMatch,false);
 assert.equal(delay.audio.tracks[0].pcmMatch,true);
 assert.equal(delay.audio.tracks[0].relativeStartDeltaMs,50);
 const unlabelled=path.join(d,'unlabelled.nut');
 ff(['-i',correct,'-map','0:v:0','-map','0:a:0','-c:v','ffv1','-c:a','pcm_s24le',unlabelled]);
 const a=cli(['inspect',unlabelled]);
 if(!a.audio[0].layout){
  const u=cli(['audio',ref,unlabelled,'--timeline-zero'],2);
  assert.equal(u.audio.tracks[0].status,'UNVERIFIED_LAYOUT');
 }
 assert.match(cli(['map',ref,'24/1','0','1'],1).message,/video stream/);
 assert.match(cli(['proxy',ref,correct],1).message,/video in both/);
 delete m.audioReference;fs.writeFileSync(p,JSON.stringify(m));assert.equal(cli(['verify',p,correct]).status,'PASS_VIDEO_ONLY');
});
test('cadence grid checks accumulated drift',()=>{
 assert(outputCadence({timeBase:[1,1000],runs:[[1,42],[1,41],[1,42],[1,42]]},'24/1'));
 assert(!outputCadence({timeBase:[1,1000],runs:[[100,42]]},'24/1'));
});

test('proxy clock tolerance allows native tick rounding but rejects accumulated drift',()=>{
 const a={timeBase:[1,60000],frames:60,runs:[[60,1001]]};
 const b={timeBase:[1,60000],frames:60,runs:[[60,1000]]};
 assert(!clocksCorrespond(a,b));assert(clocksCorrespond(a,a));
});
