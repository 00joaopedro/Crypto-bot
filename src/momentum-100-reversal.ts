import {type DailyData} from './momentum-100-data.js';
import {mean,sampleSd,type DailyCost} from './momentum-100-replay.js';
import type {Candle} from './types.js';
function simple(days:Candle[],i:number){return days[i]!.close/days[i-1]!.close-1;}
export function isExtremeReversal(days:Candle[],btc:Candle[],i:number){
 if(i<63||i>=days.length||i>=btc.length)return false;
 const shock=i-1,r=simple(days,shock),prior=Array.from({length:60},(_,k)=>simple(days,shock-1-k));
 return r<=-.08&&r<=mean(prior)-2*sampleSd(prior)&&r-simple(btc,shock)<=-.03&&days[i]!.close>days[i]!.open&&days[i]!.close>days[shock]!.close;
}
function stats(xs:number[]){
 const sorted=[...xs].sort((a,b)=>a-b),n=xs.length;
 return {count:n,meanNetPercent:n?100*mean(xs):null,medianNetPercent:n?100*(sorted[Math.floor((n-1)/2)]!+sorted[Math.floor(n/2)]!)/2:null,winRatePercent:n?100*xs.filter(x=>x>0).length/n:null};
}
export function diagnoseReversal(data:DailyData,c:DailyCost){
 const btc=data.instruments.find(x=>x.symbol==='BTC/USDT')!.days,warm=data.window.warmupDays,n=btc.length-warm;
 const friction=(1+c.slippageRate)*(1+c.spreadRate/2)-1;
 const events:{symbol:string;index:number;net:number}[]=[],perSymbol=[];
 for(const d of data.instruments.filter(x=>x.symbol!=='BTC/USDT')){
  const all:number[]=[],selected:number[]=[];let nextDecision=warm-1;
  for(let i=warm-1;i+6<d.days.length;i++){
   const net=d.days[i+6]!.open*(1-friction)*(1-c.feeRate)**2/(d.days[i+1]!.open*(1+friction))-1;
   all.push(net);
   if(i>=nextDecision&&isExtremeReversal(d.days,btc,i)){events.push({symbol:d.symbol,index:i+1,net});selected.push(net);nextDecision=i+5;}
  }
  perSymbol.push({symbol:d.symbol,events:stats(selected),allDates:stats(all)});
 }
 const weightedReference=events.length?perSymbol.reduce((sum,p)=>sum+(p.allDates.meanNetPercent??0)*p.events.count,0)/events.length:null;
 const overall=stats(events.map(e=>e.net)),blocks=[0,1,2].map(b=>stats(events.filter(e=>e.index>=warm+Math.floor(b*n/3)&&e.index<warm+Math.floor((b+1)*n/3)).map(e=>e.net)));
 return {scenario:c.name,...overall,weightedAllDatesMeanPercent:weightedReference,blocks,perSymbol,positiveDiagnostic:overall.count>=30&&overall.meanNetPercent!==null&&weightedReference!==null&&overall.meanNetPercent>Math.max(0,weightedReference)&&blocks.filter(b=>(b.meanNetPercent??0)>0).length>=2,events,diagnosticOnly:true};
}
