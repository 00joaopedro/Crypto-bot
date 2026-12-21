import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {collectOkxDailyHistory} from '../src/okx-history.js';
import {DAY,validateDailyData,type DailyData} from '../src/momentum-100-data.js';
import {features,selectDaily,buyInventory,entryPrice,exitPrice,replayDaily,benchmark} from '../src/momentum-100-replay.js';
import {isExtremeReversal,diagnoseReversal} from '../src/momentum-100-reversal.js';
import {screenMomentum} from '../src/momentum-100-screen.js';
const plan=JSON.parse(readFileSync(new URL('../examples/momentum-100.plan.json',import.meta.url),'utf8')),c=plan.costs[0],cap=plan.capital;
const rules={minimumQuantity:.00001,quantityStep:.000001,priceTick:.01};
function fixture(n=60){
 const start=Date.parse('2024-01-01'),window={startUtc:new Date(start).toISOString(),endExclusiveUtc:new Date(start+n*DAY).toISOString(),warmupDays:121};
 const days=Array.from({length:121+n},(_,i)=>{const close=100+i*.5+Math.sin(i)*1.5;return {timestamp:start+(i-121)*DAY,open:close-.2,close,high:close+1,low:close-1,volume:1000};});
 const data:DailyData={window,instruments:['BTC/USDT','ETH/USDT'].map(symbol=>({symbol,rules,days:days.map(d=>({...d}))}))};
 return data;
}
it('paginates UTC daily closed candles and rejects incomplete coverage',async()=>{
 const t=Date.parse('2024-01-01'),row=(time:number,confirm='1')=>[String(time),'1','2','.9','1.1','100','100','100',confirm];
 const fetcher=async(q:{bar:'1Dutc';after:string})=>{expect(q.bar).toBe('1Dutc');return {code:'0',data:Number(q.after)===t+2*DAY?[row(t+DAY)]:[row(t)]};};
 expect(await collectOkxDailyHistory(fetcher,'BTC-USDT',t,t+2*DAY,t+2*DAY)).toHaveLength(2);
 await expect(collectOkxDailyHistory(async()=>({code:'0',data:[row(t,'0')]}),'BTC-USDT',t,t+DAY,t+DAY)).rejects.toThrow(/Missing confirmed/);
});
it('rejects missing and duplicate daily candles or universe changes',()=>{
 const d=fixture();expect(()=>validateDailyData(d,d.window,['BTC/USDT','ETH/USDT'])).not.toThrow();
 d.instruments[0]!.days[122]!.timestamp=d.instruments[0]!.days[121]!.timestamp;
 expect(()=>validateDailyData(d,d.window,['BTC/USDT','ETH/USDT'])).toThrow(/Invalid/);
});
it('uses only closed history for momentum and does not rotate a good temporal incumbent',()=>{
 const d=fixture(),a=d.instruments[0]!.days,f=features(a,120);a[121]!.close=1;
 expect(features(a,120)).toEqual(f);
 const ranks=[{symbol:'BTC/USDT',feature:f},{symbol:'ETH/USDT',feature:{...f,score:f.score+2,return60:f.return60+.06}}];
 expect(selectDaily('temporal',ranks,'BTC/USDT',true)).toBe('BTC/USDT');
 expect(selectDaily('rotation',ranks,'BTC/USDT',false)).toBe('BTC/USDT');
 expect(selectDaily('rotation',ranks,'BTC/USDT',true)).toBe('ETH/USDT');
 ranks[1]!.feature.return60=f.return60+.04;
 expect(selectDaily('rotation',ranks,'BTC/USDT',true)).toBe('BTC/USDT');
});
it('charges taker cost, base fee and dust, rejects minimum, worsens adverse execution',()=>{
 const p=entryPrice(100,rules,c),q=buyInventory(15,p,rules,c)!;
 expect(p).toBeGreaterThan(100);expect(q.cost).toBeLessThanOrEqual(15);expect(q.quantity*p).toBeLessThan(q.cost);
 expect(exitPrice(100,rules,c)).toBeLessThan(100);
 expect(entryPrice(100,rules,plan.costs[1])).toBeGreaterThan(p);
 expect(buyInventory(.00001,p,rules,c)).toBeNull();
});
it('uses next open, caps exposure, does not force end sale or double count capital',()=>{
 const data=fixture(),r=replayDaily(data,cap,c,'temporal');
 expect(r.orders[0]!.entryTimestamp).toBe(data.instruments[0]!.days[121]!.timestamp);
 expect(r.orders[0]!.cost).toBeLessThanOrEqual(15);expect(r.ordersPlaced).toBe(1);expect(r.closedTrades).toBe(0);
 expect(r.openPosition).not.toBeNull();expect(r.realizedPnlUsdt).toBe(0);expect(r.netReturnUsdt).toBeGreaterThan(0);
 expect(r.blocks.reduce((s,b)=>s+b.netReturnUsdt,0)).toBeCloseTo(r.netReturnUsdt);
});
it('handles stop gap at actual open and prevents same-day re-entry',()=>{
 const d=fixture(),bar=d.instruments[0]!.days[122]!;bar.open=80;bar.low=79;bar.high=bar.close+2;
 const r=replayDaily(d,cap,c,'temporal'),trade=r.trades[0]!;
 expect(trade.reason).toBe('STOP_GAP');expect(trade.exitPrice).toBeLessThan(80);
 expect(r.orders.every(o=>o.entryTimestamp!==trade.exitTimestamp)).toBe(true);
});
it('halts new positions after a prior close drawdown threshold',()=>{
 const d=fixture(),r=replayDaily(d,{...cap,maxDrawdownHalt:.000001},c,'temporal');
 expect(r.halted).toBe(true);expect(r.ordersPlaced).toBe(1);
});
it('reversal signal uses prior shock and stabilization, not future, and diagnostic is not a trading strategy',()=>{
 const d=fixture(),btc=d.instruments[0]!.days,eth=d.instruments[1]!.days,i=125;
 const old=eth[i-2]!.close;eth[i-1]!.close=old*.85;eth[i]!.open=old*.85;eth[i]!.close=old*.88;
 expect(isExtremeReversal(eth,btc,i)).toBe(true);eth[i+1]!.close=1;expect(isExtremeReversal(eth,btc,i)).toBe(true);
 const r=diagnoseReversal(d,c);expect(r.diagnosticOnly).toBe(true);expect(r.positiveDiagnostic).toBe(false);
});
it('never approves marked-only or tiny-sample profits and benchmark respects cash allocation',()=>{
 const d=fixture(),a=replayDaily(d,cap,c,'temporal'),b=replayDaily(d,cap,plan.costs[1],'temporal');
 expect(benchmark(d,c,0).netReturnUsdt).toBe(0);
 expect(benchmark(d,c,15).netReturnUsdt).toBeLessThan(benchmark(d,c,100).netReturnUsdt);
 expect(screenMomentum([a,b],[benchmark(d,c,15),benchmark(d,plan.costs[1],15)]).passed).toBe(false);
});
