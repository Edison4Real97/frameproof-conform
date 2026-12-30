'use strict';
function pair(s){
 if(!/^\d+\/\d+$/.test(s))throw Error('Invalid time base')
 const [a,b]=s.split('/').map(BigInt)
 if(!a||!b)throw Error('Invalid frame rate')
 return [a,b]
}
// Transform signed ticks to timeline frames without rounding through seconds.
function frameAt(ticks,timeBase,rate,mode='nearest'){
 const [a,b]=pair(timeBase),[c,d]=pair(rate)
 const n=BigInt(ticks)*a*c,den=b*d
 const q=n/den,r=n%den
 if(mode==='floor')return q-(r<0n?1n:0n)
 if(mode==='ceil')return q+(r>0n?1n:0n)
 if(mode!=='nearest')throw Error('Unknown rounding mode')
 return q+(2n*r>=den?1n:2n*r<=-den?-1n:0n)
}

module.exports={frameAt};
