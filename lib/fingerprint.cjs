'use strict'
const fs=require('node:fs')
const {createHash}=require('node:crypto')
async function fingerprint(file,progress=()=>{}){
 const h=createHash('sha256'),stat=await fs.promises.stat(file)
 if(!stat.isFile())throw Error('Select a regular source file')
 let count=0,last=-1
 for await(const chunk of fs.createReadStream(file,{highWaterMark:1024*1024})){
  h.update(chunk);count+=chunk.length
  const pct=Math.floor(100*count/stat.size)
  if(last!==pct)progress(last=pct)
 }
 const after=await fs.promises.stat(file)
 if(!count||count!==stat.size||after.mtimeMs!==stat.mtimeMs||after.size!==count||stat.ino!==after.ino||stat.ctimeMs!==after.ctimeMs)throw Error('Source changed during fingerprinting')
 return {sha256:h.digest('hex'),bytes:count,modified:after.mtimeMs,changed:after.ctimeMs}
}
module.exports={fingerprint}
