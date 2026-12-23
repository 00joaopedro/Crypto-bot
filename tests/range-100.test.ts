import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {rangeSignal,marketAllows,intradayExit} from '../src/range-100-signals.js';
import {plannedRange,replayRange} from '../src/range-100-replay.js';
import {DAY,type DailyData} from '../src/momentum-100-data.js';
const old=JSON.parse(readFileSync(new URL('../examples/momentum-100.plan.json',import.meta.url),'utf8'));
const rules={minimumQuantity:.00001,quantityStep:.000001,priceTick:.01};
const c=old.costs[0];
function fixture():DailyData{
 const start=Date.UTC(2024,0,1),window={startUtc:new Date(start).toISOString(),endExclusiveUtc:new Date(start+30*DAY).toISOString(),warmupDays:121};
 const days=Array.from({length:151},(_,i)=>{const close=100+Math.sin(i*2)*2;return {timestamp:start+(i-121)*DAY,open:close-.1,close,high:110,low:90,volume:100000};});
 days[119]={...days[119]!,open:94,close:93,low:90,high:96};
 days[120]={...days[120]!,open:94,close:95,low:93,high:96};
 days[121]={...days[121]!,open:94,close:96,low:93,high:101};
 return {window,instruments:['BTC/USDT','ETH/USDT','SOL/USDT'].map(symbol=>({symbol,rules,days:structuredClone(days)}))};
}
it('detects confirmed range recovery from a frozen box without using future bars',()=>{
 const d=fixture().instruments[0]!.days,s=rangeSignal(d,120);
 expect(s).not.toBeNull();expect(s!.low).toBe(90);expect(s!.target).toBe(100);
 d[121]!.high=10000;d[121]!.close=10000;expect(rangeSignal(d,120)).toEqual(s);
 d[120]!.low=85;expect(rangeSignal(d,120)).toBeNull();
});
it('rejects asset trends or lack of liquidity',()=>{
 const d=fixture().instruments[0]!.days;
 for(let i=0;i<=120;i++)d[i]!.volume=1;
 expect(rangeSignal(d,120)).toBeNull();
});
it('separates regime variants and defensive guard',()=>{
 expect(marketAllows('range-control','risk-on',-.5,0)).toBe(true);
 expect(marketAllows('range-complement','risk-on',.1,.9)).toBe(false);
 expect(marketAllows('range-complement','risk-off',-.05,.25)).toBe(true);
 expect(marketAllows('range-complement','risk-off',-.051,.9)).toBe(false);
 expect(marketAllows('range-neutral','risk-off',0,.5)).toBe(false);
 expect(marketAllows('range-neutral','neutral',0,.5)).toBe(true);
});
it('rejects gaps and weak net reward/risk, applies fee stress',()=>{
 const s={low:90,stop:89,target:110,vol:.03};
 expect(plannedRange(s,95,rules,c)).not.toBeNull();
 expect(plannedRange(s,110,rules,c)).toBeNull();
 expect(plannedRange(s,89,rules,c)).toBeNull();
 expect(plannedRange(s,105,rules,c)).toBeNull();
 const p=plannedRange(s,95,rules,c)!,q=plannedRange(s,95,rules,old.costs[1])!;
 expect(q.rr).toBeLessThan(p.rr);
});
it('stop wins when both levels hit; stop gaps worse and targets conservative',()=>{
 const b=fixture().instruments[0]!.days[121]!;
 expect(intradayExit({...b,low:85,high:115},90,110)).toEqual({price:90,reason:'STOP_LOSS'});
 expect(intradayExit({...b,open:80,low:79},90,110)).toEqual({price:80,reason:'STOP_LOSS'});
 expect(intradayExit({...b,open:115,low:112,high:120},90,110)).toEqual({price:110,reason:'TARGET'});
});
it('reconciles realized and marked terms, never exceeds aggregate risk, and executes only after signal close',()=>{
 const d=fixture();
 // Add a lower-risk confirmed entry with target further from the next open.
 for(const x of d.instruments){
  for(let i=106;i<119;i++){const b=x.days[i]!;b.high=b.close+1;b.low=b.open-1;}
  x.days[121]!.open=92;x.days[121]!.low=91;
 }
 const r=replayRange(d,old.capital,c,'range-control');
 expect(r.marks).toHaveLength(30);expect(r.orders.length).toBeGreaterThan(0);
 expect(r.orders[0]!.entryTimestamp).toBe(d.instruments[0]!.days[121]!.timestamp);
 expect(r.maxConcurrent).toBeLessThanOrEqual(2);expect(r.maxEntryRiskRate).toBeLessThanOrEqual(.01);
 expect(r.blocks.reduce((s,b)=>s+b.netReturnUsdt,0)).toBeCloseTo(r.netReturnUsdt);
 expect(r.byRegime.reduce((s,b)=>s+b.netReturnUsdt,0)).toBeCloseTo(r.netReturnUsdt);
});
