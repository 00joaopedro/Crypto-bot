import { emaSeries, averageTrueRange } from './indicators.js';
import { aggregateFourHours } from './trend-horizon.js';
import { floorTick, validateSwingData, type SwingData, type SwingSignal, type SwingWindow } from './swing-v2-signals.js';
import type { Candle } from './types.js';

const DAY = 86_400_000, HOUR = 3_600_000, FOUR = HOUR*4;
export function completeUtcDays(hours: Candle[]): Candle[] {
  const groups = new Map<number,Candle[]>();
  for (const h of hours) {
    const t = Math.floor(h.timestamp/DAY)*DAY;
    const row = groups.get(t) ?? [];
    row.push(h); groups.set(t,row);
  }
  return [...groups].filter(([t,row]) => row.length===24 && row.every((h,i)=>h.timestamp===t+i*HOUR))
    .map(([timestamp,row])=>{const traded=row.filter(c=>c.volume>0),prices=traded.length?traded:row;return {timestamp,open:prices[0]!.open,close:prices.at(-1)!.close,
      high:Math.max(...prices.map(c=>c.high)),low:Math.min(...prices.map(c=>c.low)),volume:row.reduce((s,c)=>s+c.volume,0)};});
}
export function dailyContinuationChecks(four: Candle[], days: Candle[]) {
  if(four.length<21) return null;
  const bar=four.at(-1)!, prior=four.slice(0,-1);
  const closed=days.filter(d=>d.timestamp+DAY<=bar.timestamp+FOUR);
  if(closed.length<25) return null;
  const e=emaSeries(closed.map(d=>d.close),20), top=Math.max(...prior.slice(-12).map(c=>c.high));
  const atr=averageTrueRange(prior,14), atrNow=averageTrueRange(four,14), volume=prior.slice(-20).reduce((s,c)=>s+c.volume,0)/20;
  const checks={regime:closed.at(-1)!.close>e.at(-1)! && [1,2,3].every(k=>e.at(-k)!>e.at(-k-1)!),
    breakout:bar.close>top,body:bar.close-bar.open>=.5*atr&&bar.close>bar.open,volume:volume>0&&bar.volume>=1.2*volume,atr:atr>0&&atrNow>0};
  return {checks,top,atrNow,structuralStop:Math.min(...four.slice(-4).map(c=>c.low))-.25*atrNow};
}
export function scanDailyContinuation(data:SwingData, protocol:any, window:SwingWindow) {
  validateSwingData(data,window);
  const start=Date.parse(window.evaluationStartUtc),signals:SwingSignal[]=[],funnel=[];
  for(const d of data.instruments) {
    const four=aggregateFourHours(d.hours),days=completeUtcDays(d.hours);
    const row={symbol:d.symbol,decisions:0,transitions:0,signals:0,invalidStopRejected:0,passed:{} as Record<string,number>};
    let previous=false;
    for(let i=248;i<four.length-1;i++){
      const b=four[i]!,time=b.timestamp+FOUR,f=dailyContinuationChecks(four.slice(0,i+1),days);
      if(!f)throw new Error('Insufficient daily warmup');
      const raw=Object.values(f.checks).every(Boolean),transition=raw&&!previous; previous=raw;
      if(time<start)continue;
      row.decisions++; row.transitions+=Number(transition);
      for(const [key,value] of Object.entries(f.checks))row.passed[key]=(row.passed[key]??0)+Number(value);
      if(!transition)continue;
      const tick=protocol.rules[d.symbol].priceTick,limit=floorTick(f.top*1.0015,tick);
      const stop=floorTick(Math.min(f.structuralStop,limit-1.2*f.atrNow),tick);
      if(stop<=0||stop>=limit){row.invalidStopRejected++;continue;}
      signals.push({symbol:d.symbol,decisionTimestamp:b.timestamp,entryHour:time,limit,stop,atr4h:f.atrNow});row.signals++;
    }
    funnel.push(row);
  }
  signals.sort((a,b)=>a.entryHour-b.entryHour||data.instruments.findIndex(d=>d.symbol===a.symbol)-data.instruments.findIndex(d=>d.symbol===b.symbol));
  return {signals,funnel};
}
