import {mean,type features} from './momentum-100-replay.js';
import type {DailyData} from './momentum-100-data.js';
import type {Rank,RotationSelector} from './rotation-100-replay.js';
import type {Candle} from './types.js';
export type Regime='risk-on'|'neutral'|'risk-off';
export function classifyRegime(btcAbove:boolean,btcReturn60:number,breadth:number):Regime{
 if(!btcAbove||btcReturn60<=0||breadth<.4)return 'risk-off';
 return breadth>=.6?'risk-on':'neutral';
}
export function logReturns(days:Candle[],i:number){
 if(i<60||i>=days.length)throw Error('Insufficient closed return observations');
 return Array.from({length:60},(_,k)=>Math.log(days[i-59+k]!.close/days[i-60+k]!.close));
}
export function correlation(a:number[],b:number[]):number|null{
 if(a.length!==60||b.length!==60||[...a,...b].some(x=>!Number.isFinite(x)))return null;
 const ma=mean(a),mb=mean(b),aa=a.reduce((s,x)=>s+(x-ma)**2,0),bb=b.reduce((s,x)=>s+(x-mb)**2,0);
 if(aa<=0||bb<=0)return null;
 return Math.max(-1,Math.min(1,a.reduce((s,x,i)=>s+(x-ma)*(b[i]!-mb),0)/Math.sqrt(aa*bb)));
}
export function turnoverMedian(days:Candle[],i:number){
 if(i<29||i>=days.length)throw Error('Insufficient closed turnover observations');
 const values=days.slice(i-29,i+1).map(b=>b.close*b.volume).sort((a,b)=>a-b);
 return (values[14]!+values[15]!)/2;
}
export function regimeAt(data:DailyData,ranks:Rank[],i:number){
 const btc=data.instruments.find(d=>d.symbol==='BTC/USDT')!,bf=ranks.find(d=>d.symbol==='BTC/USDT')!.feature;
 return classifyRegime(bf.price>mean(btc.days.slice(i-99,i+1).map(b=>b.close)),bf.return60,ranks.filter(r=>r.feature.rotation).length/ranks.length);
}
type Candidate={symbol:string;feature:ReturnType<typeof features>;turnover:number;returns:number[]};
export function selectAdaptive(candidates:Candidate[],incumbents:string[],regime:Regime,slots:number,filterCorrelation:boolean){
 const limit=regime==='risk-off'?0:regime==='neutral'?1:slots;
 const eligible=candidates.filter(x=>x.feature.rotation&&x.feature.score>0&&x.turnover>=1_000_000)
  .sort((a,b)=>(b.feature.score+(incumbents.includes(b.symbol)?.25:0))-(a.feature.score+(incumbents.includes(a.symbol)?.25:0)));
 const chosen:Candidate[]=[];
 for(const x of eligible){
  if(chosen.length>=limit)break;
  if(filterCorrelation&&chosen.some(p=>{const rho=correlation(x.returns,p.returns);return rho===null||rho>.75;}))continue;
  chosen.push(x);
 }
 return chosen.map(x=>x.symbol);
}
export function adaptiveSelector(data:DailyData,slots:number,filterCorrelation:boolean):RotationSelector{
 const bySymbol=new Map(data.instruments.map(d=>[d.symbol,d]));
 return (ranks,incumbents,i)=>{
  const regime=regimeAt(data,ranks,i);
  return selectAdaptive(ranks.map(r=>({...r,turnover:turnoverMedian(bySymbol.get(r.symbol)!.days,i),returns:logReturns(bySymbol.get(r.symbol)!.days,i)})),incumbents,regime,slots,filterCorrelation);
 };
}
