'use strict';
// Rational timeline-to-source-frame mapping.
// Output sample is centered in each timeline frame; exact midpoint ties use the preceding display frame.
const safe=Number.isSafeInteger;
function check(ok){if(!ok)throw Error('Invalid or unsupported frame-clock mapping')}
function ratio(value){const pair=String(value).split('/').map(Number);check(pair.length===2&&pair.every(x=>safe(x)&&x>0));return pair;}
function mapRange(clock,start,end,rate){
 const [num,den]=ratio(clock.timeBase.join('/')),[fps,div]=ratio(rate)
 check(safe(start)&&safe(end)&&start>=0&&end>start&&end-start<=1000000)
 check(safe(clock.origin)&&safe(clock.end)&&safe(clock.frames)&&clock.frames>0)
 const units=BigInt(num)*BigInt(fps),scale=BigInt(den)*BigInt(div)
 const length=BigInt(clock.end)-BigInt(clock.origin)
 check(BigInt(end)<=(2n*length*units+scale)/(2n*scale))
 let pos=0n,n=0,i=start
 const out=[]
 for(const [count,step] of clock.runs){
  check(safe(count)&&count>0&&safe(step)&&step>0&&safe(n+count))
  const stop=pos+BigInt(count)*BigInt(step)
  for(;i<end;i++){
   const center=(2n*BigInt(i)+1n)*scale
   if(center>2n*stop*units)break
   const index=n+Number((center-1n-2n*pos*units)/(2n*units*BigInt(step)))
   check(index>=n&&index<n+count)
   out.push(index)
  }
  n+=count;pos=stop
 }
 check(n===clock.frames&&pos===length&&out.length===end-start)
 return out
}

module.exports={mapRange,ratio};
