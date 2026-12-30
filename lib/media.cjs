'use strict';
const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { fingerprint } = require('./fingerprint.cjs');
const { ratio } = require('./map-range.cjs');
const run = promisify(execFile);
const ffprobe = process.env.FRAMEPROOF_FFPROBE || 'ffprobe';
const ffmpeg = process.env.FRAMEPROOF_FFMPEG || 'ffmpeg';
const FRAME_BYTES = 64*36;
function requireThat(value, message) { if (!value) throw Error(message); }
function integer(value) {
  if (value == null || !/^-?\d+$/.test(String(value))) return null;
  const n = Number(value); return Number.isSafeInteger(n) ? n : null;
}
async function local(file) {
  const p = await fs.realpath(file);
  const s = await fs.stat(p);
  requireThat(s.isFile(), 'Input must be a local regular file');
  return p;
}
async function stamp(file) {
  const s=await fs.stat(file,{bigint:true});
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');
}
async function probeJson(args) {
  // Bounded JSON metadata; large-file streaming index is a subsequent milestone.
  const {stdout}=await run(ffprobe,['-v','error','-protocol_whitelist','file,pipe',...args],
   {maxBuffer:128*1024*1024,timeout:300000,windowsHide:true});
  return JSON.parse(stdout);
}
async function streams(file) {
  const info=await probeJson(['-show_streams','-show_format','-of','json',file]);
  const video=info.streams.filter(s=>s.codec_type==='video' &&
    !s.disposition?.attached_pic && !s.disposition?.timed_thumbnails && !s.disposition?.still_image);
  return {video,audio:info.streams.filter(s=>s.codec_type==='audio'),format:info.format};
}
function clockFromFrames(frames, stream) {
  const timeBase=ratio(stream.time_base);
  requireThat(frames.length>0,'No decoded video frames');
  const pts=frames.map(f=>integer(f.best_effort_timestamp));
  requireThat(pts.every(Number.isSafeInteger),'Decoded frame timestamp missing or unsafe');
  const last=frames.at(-1);
  let dur=integer(last.duration) ?? integer(last.pkt_duration);
  let finalFrom='decoded-frame-duration';
  if (!(dur>0)) {
    const start=integer(stream.start_pts), length=integer(stream.duration_ts);
    dur=start!=null && length!=null ? start+length-pts.at(-1) : null;
    finalFrom='declared-stream-end';
  }
  requireThat(Number.isSafeInteger(dur)&&dur>0,'Cannot verify the exclusive end of the final decoded frame');
  const end=pts.at(-1)+dur;
  requireThat(Number.isSafeInteger(end),'Frame clock overflow');
  const runs=[];
  for(let i=0;i<pts.length;i++){
    const step=(pts[i+1]??end)-pts[i];
    requireThat(Number.isSafeInteger(step)&&step>0,'Decoded timestamps duplicate or non-monotonic');
    if(runs.at(-1)?.[1]===step) runs.at(-1)[0]++;
    else runs.push([1,step]);
  }
  requireThat(Number.isSafeInteger(end-pts[0]),'Frame clock span overflow');
  return {clock:{timeBase,origin:pts[0],frames:pts.length,end,runs},finalFrom,
   timing:runs.length===1?'constant-display-intervals':'variable-display-intervals'};
}
function audioMeta(s) {
 return {stream:s.index,codec:s.codec_name,sampleRate:integer(s.sample_rate),
 channels:s.channels,layout:s.channel_layout??null,timeBase:s.time_base??null,
 startPts:integer(s.start_pts),durationTicks:integer(s.duration_ts)};
}
function formatNameForWav(format){return String(format?.format_name??'').split(',').includes('wav');}
async function inspect(file) {
  const p=await local(file),before=await stamp(p);
  const {video,audio,format}=await streams(p);
  // A PCM WAV reference can be inspected without a video stream. Its alignment
  // to the edit is an explicit manifest declaration, never inferred from a filename.
  if(video.length===0 && formatNameForWav(format) && audio.length===1 && /^pcm_/.test(audio[0].codec_name)){
    const a=audioMeta(audio[0]),info=await fingerprint(p);
    requireThat(a.channels>0 && a.sampleRate>0,'WAV audio format unavailable');
    const conventional=a.channels===1?'mono':a.channels===2?'stereo':null;
    if(!a.layout&&conventional){a.layout=conventional;a.layoutBasis='conventional-PCM-WAV-channel-order';}
    else a.layoutBasis=a.layout?'declared':'unknown';
    requireThat(await stamp(p)===before,'Source changed during inspection');
    return {path:p,stamp:before,report:{schemaVersion:1,status:'INDEXED_AUDIO_ONLY',kind:'PCM_WAV_REFERENCE',warnings:[],sha256:info.sha256,bytes:info.bytes,video:null,audio:[a]}};
  }
  requireThat(video.length===1,'Exactly one playable video stream or one PCM WAV audio reference is required');
  const v=video[0];
  const {frames}=await probeJson(['-select_streams',String(v.index),'-show_frames',
   '-show_entries','frame=best_effort_timestamp,duration,pkt_duration','-of','json',p]);
  const {clock,timing,finalFrom}=clockFromFrames(frames||[],v);
  const info=await fingerprint(p);
  const warnings=[];
  if(integer(v.nb_frames)!=null&&integer(v.nb_frames)!==clock.frames)warnings.push('declared-frame-count-differs-from-decode');
  if(finalFrom==='declared-stream-end')warnings.push('final-end-from-stream-metadata');
  requireThat(await stamp(p)===before,'Source changed during inspection');
  return {path:p,stamp:before,report:{schemaVersion:1,status:warnings.length?'REVIEW':'INDEXED',warnings,sha256:info.sha256,bytes:info.bytes,
   video:{stream:v.index,codec:v.codec_name,width:v.width,height:v.height,nominalRate:v.avg_frame_rate,
   declaredFrames:integer(v.nb_frames),frameCountMatches:integer(v.nb_frames)==null?null:integer(v.nb_frames)===clock.frames,
   timing,finalFrom,clock},audio:audio.map(audioMeta)}};
}
async function decode(file,args,onChunk) {
 const p=await local(file);
 const proc=spawn(ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe','-i',p,...args],
  {stdio:['ignore','pipe','pipe'],windowsHide:true});
 let stderr='';
 proc.stderr.on('data',b=>{if(stderr.length<1000)stderr+=b.toString()});
 const completion=new Promise((resolve,reject)=>{
   proc.once('error', reject);
   proc.once('close',code=>code===0?resolve():reject(Error('FFmpeg decoding failed')));
 });
 completion.catch(()=>{});
 try {
  for await (const chunk of proc.stdout) await onChunk(chunk);
  await completion;
 } catch(e) {proc.kill();await completion.catch(()=>{});throw e;}
}
async function decodeFrames(file, stream, onFrame) {
 let pending=Buffer.alloc(0),i=0;
 await decode(file,['-map','0:'+stream,'-an','-sn','-dn','-vf','scale=64:36:flags=area,format=gray',
  '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','gray','pipe:1'],chunk=>{
   const combined=pending.length?Buffer.concat([pending,chunk]):chunk;
   let off=0;
   while(off+FRAME_BYTES<=combined.length){
    onFrame(i++,combined.subarray(off,off+FRAME_BYTES));off+=FRAME_BYTES;
   }
   pending=Buffer.from(combined.subarray(off));
 });
 requireThat(pending.length===0,'Partial decoded frame');
 return i;
}
async function audioDigest(file,s) {
 requireThat(s.channels>0 && s.sampleRate>0,'Audio stream format unavailable');
 let bytes=0;const digest=createHash('sha256');
 await decode(file,['-map','0:'+s.stream,'-vn','-sn','-dn','-c:a','pcm_s32le','-f','s32le','pipe:1'],
  chunk=>{bytes+=chunk.length;digest.update(chunk)});
 requireThat(bytes%(s.channels*4)===0,'Partial PCM sample');
 return {...s,samplesPerChannel:bytes/(s.channels*4),pcmSha256:digest.digest('hex')};
}
function relativeStart(a,clock) {
 if(a.startPts==null||!a.timeBase)return null;
 const [an,ad]=ratio(a.timeBase),[vn,vd]=clock.timeBase;
 const numerator=BigInt(a.startPts)*BigInt(an)*BigInt(vd)-BigInt(clock.origin)*BigInt(vn)*BigInt(ad);
 const denominator=BigInt(ad)*BigInt(vd);
 return {n:numerator,d:denominator};
}
async function compareAudio(reference,render,alignment) {
 const wav=reference.report.kind==='PCM_WAV_REFERENCE';
 requireThat(!wav||alignment==='timeline-zero','PCM WAV requires explicit audioReference.alignment=timeline-zero');
 requireThat(render.report.video?.clock,'Rendered output requires video clock');
 const rr=reference.report.audio,tt=render.report.audio;
 if(rr.length!==tt.length)return {status:'FAIL',reason:'audio-stream-count',expected:rr.length,observed:tt.length};
 if(!rr.length)return {status:'NO_AUDIO',reason:'both-files-have-no-audio'};
 const tracks=[];
 for(let i=0;i<rr.length;i++){
  const a=await audioDigest(reference.path,rr[i]),b=await audioDigest(render.path,tt[i]);
  // In a PCM WAV, the first PCM sample is the declared timeline zero. Do not infer
  // a nonzero file start or silently assert alignment if the caller did not declare it.
  const p=wav?(a.startPts===null||a.startPts===0?{n:0n,d:1n}:null):relativeStart(a,reference.report.video.clock),q=relativeStart(b,render.report.video.clock);
  const startMatch=p&&q?p.n*q.d===q.n*p.d:null;
  const relativeStartDeltaMs=p&&q?Number(q.n*p.d-p.n*q.d)*1000/Number(p.d*q.d):null;
  const channelsMatch=a.channels===b.channels&&a.sampleRate===b.sampleRate;
  const layoutKnown=!!a.layout&&!!b.layout;
  // Unknown channel meaning is not evidence of equality, even when bytes match.
  const formatMatch=!channelsMatch?false:!layoutKnown?null:a.layout===b.layout;
  const pcmMatch=a.pcmSha256===b.pcmSha256&&a.samplesPerChannel===b.samplesPerChannel;
  tracks.push({track:i,formatMatch,pcmMatch,startMatch,relativeStartDeltaMs,
   status:formatMatch===false||!pcmMatch||startMatch===false?'FAIL':formatMatch===null?'UNVERIFIED_LAYOUT':startMatch===null?'UNVERIFIED_START':'PASS',
   expected:{channels:a.channels,rate:a.sampleRate,samples:a.samplesPerChannel},
   observed:{channels:b.channels,rate:b.sampleRate,samples:b.samplesPerChannel}});
 }
 return {status:tracks.some(t=>t.status==='FAIL')?'FAIL':tracks.every(t=>t.status==='PASS')?'PASS':'REVIEW',alignment:wav?'declared-timeline-zero':'video-relative',tracks};
}
module.exports={inspect,clockFromFrames,decodeFrames,compareAudio,stamp,local,requireThat,FRAME_BYTES};
