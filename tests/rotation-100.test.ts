import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {DAY,type DailyData} from '../src/momentum-100-data.js';
import {features,replayDaily} from '../src/momentum-100-replay.js';
import {rebalanceDate,rotationSelection,replayRotation,type Variant} from '../src/rotation-100-replay.js';
import {extendDailyData} from '../src/rotation-100-data.js';
const prior=JSON.parse(readFileSync(new URL('../examples/momentum-100.plan.json',import.meta.url),'utf8')),plan=JSON.parse(readFileSync(new URL('../examples/rotation-100.plan.json',import.meta.url),'utf8')),ref=plan.variants[0] as Variant,c=prior.costs[0],cap=prior.capital;
const rules={minimumQuantity:.00001,quantityStep:.000001,priceTick:.01};
function fixture(n=60){
 const start=Date.parse('2024-01-01'),window={startUtc:new Date(start).toISOString(),endExclusiveUtc:new Date(start+n*DAY).toISOString(),warmupDays:121};
 const instruments=['BTC/USDT','ETH/USDT','SOL/USDT'].map((symbol,k)=>({symbol,rules,days:Array.from({length:121+n},(_,i)=>{const close=100+i*(.5+k*.1)+Math.sin(i)*1.5;return {timestamp:start+(i-121)*DAY,open:close-.2,close,high:close+1,low:close-1,volume:1000};})}));
 return {window,instruments} satisfies DailyData;
}
it('anchors 7d on Monday, 14d on alternating Mondays, 3d on fixed UTC dates including before anchor',()=>{
 const t=Date.UTC(2024,0,1);expect(rebalanceDate(t,7)).toBe(true);expect(rebalanceDate(t-DAY*7,7)).toBe(true);expect(rebalanceDate(t+7*DAY,14)).toBe(false);expect(rebalanceDate(t+14*DAY,14)).toBe(true);expect(rebalanceDate(t-3*DAY,3)).toBe(true);expect(rebalanceDate(t+DAY,3)).toBe(false);
});
it('preserves prior one-slot rotation ledger, marks, and rejections',()=>{
 const d=fixture();for(const cost of prior.costs){const a=replayDaily(d,cap,cost,'rotation'),b=replayRotation(d,cap,cost,ref);expect(b.marks).toEqual(a.marks);expect(b.trades).toEqual(a.trades);expect(b.orders.map(({initialRiskUsdt,...p})=>p)).toEqual(a.orders);expect(b.rejects).toEqual(a.rejects);}
});
it('retains incumbent within five points, selects two unique assets and exits when market filter fails on scheduled day',()=>{
 const d=fixture(),f=features(d.instruments[0]!.days,120),r=[{symbol:'BTC/USDT',score:.1,feature:f},{symbol:'ETH/USDT',score:.14,feature:f},{symbol:'SOL/USDT',score:.12,feature:f}];
 expect(rotationSelection(r,['BTC/USDT'],1,true,true)).toEqual(['BTC/USDT']);
 expect(rotationSelection(r,[],2,true,true)).toEqual(['ETH/USDT','SOL/USDT']);
 expect(rotationSelection(r,['BTC/USDT'],1,false,false)).toEqual(['BTC/USDT']);
 expect(rotationSelection(r,['BTC/USDT'],1,true,false)).toEqual([]);
});
it('shares risk across two simultaneous slots, caps alt allocation and does not double-own a symbol',()=>{
 const d=fixture(),r=replayRotation(d,cap,c,{...ref,slots:2});
 expect(r.maxConcurrent).toBe(2);expect(r.maxEntryRiskRate).toBeLessThanOrEqual(.01);expect(r.orders[0]!.symbol).not.toBe(r.orders[1]!.symbol);
 expect(r.orders.every(o=>o.initialRiskUsdt<=.5+1e-7)).toBe(true);
 expect(r.orders.filter(o=>o.symbol!=='BTC/USDT').every(o=>o.cost<=5+1e-7)).toBe(true);
 expect(r.orders[0]!.cost+r.orders[1]!.cost).toBeLessThanOrEqual(10);
});
it('handles stop gaps and never reuses freed slots on the same day',()=>{
 const d=fixture();for(const x of d.instruments){const b=x.days[128]!;b.open=70;b.low=69;}
 const r=replayRotation(d,cap,c,{...ref,slots:2});
 const stopped=r.trades.filter(t=>t.reason==='STOP_GAP');expect(stopped.length).toBeGreaterThan(0);
 for(const t of stopped){expect(t.exitPrice).toBeLessThan(70);expect(r.orders.every(o=>o.entryTimestamp!==t.exitTimestamp)).toBe(true);}
});
it('uses only previous closed bars to choose first entry and reconciles annual and block return',()=>{
 const d=fixture(),a=replayRotation(d,cap,c,ref);for(const x of d.instruments)x.days[122]!.close=1000;
 const b=replayRotation(d,cap,c,ref);expect(b.orders[0]).toEqual(a.orders[0]);
 expect(a.blocks.reduce((s,b)=>s+b.netReturnUsdt,0)).toBeCloseTo(a.netReturnUsdt);expect(a.annual.reduce((s,b)=>s+b.netReturnUsdt,0)).toBeCloseTo(a.netReturnUsdt);
});
it('joins the prefix without modifying any prior candle or rules, rejects gaps and overlap',()=>{
 const d=fixture(),window={...d.window,startUtc:new Date(Date.parse(d.window.startUtc)-DAY).toISOString()};
 const prefix=Object.fromEntries(d.instruments.map(x=>[x.symbol,[{...x.days[0]!,timestamp:x.days[0]!.timestamp-DAY}]]));
 const a=extendDailyData(d,window,prefix);expect(a.instruments[0]!.days.slice(1)).toEqual(d.instruments[0]!.days);expect(a.instruments[0]!.rules).toEqual(d.instruments[0]!.rules);
 expect(()=>extendDailyData(d,window,{})).toThrow();
 prefix['BTC/USDT']![0]!.timestamp+=DAY;expect(()=>extendDailyData(d,window,prefix)).toThrow();
});
