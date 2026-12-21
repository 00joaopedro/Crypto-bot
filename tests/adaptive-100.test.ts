import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {classifyRegime,correlation,logReturns,turnoverMedian,selectAdaptive,adaptiveSelector} from '../src/adaptive-100-policy.js';
import {expandDaily,validateExpansion} from '../src/adaptive-100-data.js';
import {DAY,type DailyData} from '../src/momentum-100-data.js';
import {features} from '../src/momentum-100-replay.js';
import {replayRotation,type Variant} from '../src/rotation-100-replay.js';
const plan=JSON.parse(readFileSync(new URL('../examples/momentum-100.plan.json',import.meta.url),'utf8'));
function fixture():DailyData{
 const start=Date.UTC(2024,0,1),window={startUtc:new Date(start).toISOString(),endExclusiveUtc:new Date(start+60*DAY).toISOString(),warmupDays:121};
 return {window,instruments:['BTC/USDT','ETH/USDT','SOL/USDT','XRP/USDT'].map((symbol,k)=>({symbol,rules:{minimumQuantity:.00001,quantityStep:.000001,priceTick:.01},days:Array.from({length:181},(_,i)=>{const close=100+i*.7+Math.sin(i*(1+k*.25))*1.5;return {timestamp:start+(i-121)*DAY,open:close-.1,close,high:close+1,low:close-1,volume:100000};})}))};
}
it('classifies regimes without treating breadth alone as an uptrend',()=>{
 expect(classifyRegime(true,.1,.6)).toBe('risk-on');expect(classifyRegime(true,.1,.4)).toBe('neutral');expect(classifyRegime(true,.1,.39)).toBe('risk-off');expect(classifyRegime(false,.1,1)).toBe('risk-off');expect(classifyRegime(true,0,1)).toBe('risk-off');
});
it('calculates correlations with undefined constant or incomplete samples rejected',()=>{
 const a=Array.from({length:60},(_,i)=>Math.sin(i));expect(correlation(a,a)).toBeCloseTo(1);expect(correlation(a,a.map(x=>-x))).toBeCloseTo(-1);expect(correlation(a,a.map(()=>0))).toBeNull();expect(correlation(a,a.slice(1))).toBeNull();
});
it('uses only closed observations for liquidity and correlation',()=>{
 const d=fixture().instruments[0]!.days,a=logReturns(d,120),v=turnoverMedian(d,120);d[121]!.close=99999;d[121]!.volume=0;expect(logReturns(d,120)).toEqual(a);expect(turnoverMedian(d,120)).toEqual(v);
});
it('filters correlated or illiquid assets, retains incumbent on close score, limits neutral and cash regimes',()=>{
 const d=fixture(),f=features(d.instruments[0]!.days,120),a=Array.from({length:60},(_,i)=>Math.sin(i));
 const rows=[{symbol:'A',feature:{...f,rotation:true,score:1},turnover:2e6,returns:a},{symbol:'B',feature:{...f,rotation:true,score:1.1},turnover:2e6,returns:a},{symbol:'C',feature:{...f,rotation:true,score:.8},turnover:2e6,returns:a.map(x=>-x)},{symbol:'D',feature:{...f,rotation:true,score:3},turnover:999999,returns:a}];
 expect(selectAdaptive(rows,['A'],'risk-on',4,true)).toEqual(['A','C']);expect(selectAdaptive(rows,['A'],'risk-on',4,false)).toEqual(['A','B','C']);expect(selectAdaptive(rows,['A'],'neutral',4,true)).toEqual(['A']);expect(selectAdaptive(rows,['A'],'risk-off',4,true)).toEqual([]);
});
it('four slots share 1% entry risk and legacy selector rejects invalid oversubscribed output',()=>{
 const d=fixture(),v:Variant={name:'four',intervalDays:7,slots:4,ranking:'r60',marketFilter:false,volBudget:.005};
 const r=replayRotation(d,plan.capital,plan.costs[0],v,adaptiveSelector(d,4,false));expect(r.maxConcurrent).toBe(4);expect(r.maxEntryRiskRate).toBeLessThanOrEqual(.01);
 expect(r.orders.slice(0,4).every(x=>x.initialRiskUsdt<=.25+1e-7)).toBe(true);expect(()=>replayRotation(d,plan.capital,plan.costs[0],v,()=>['BTC/USDT','BTC/USDT'])).toThrow('Invalid rotation selection');
});
it('preserves archived history and reports only explicit coverage exclusions; fails on insufficient coverage or network errors',async()=>{
 const d=fixture(),added={...d.instruments[0]!,symbol:'ADA/USDT'};
 const collect=async(_w:DailyData['window'],symbols:string[])=>{if(symbols[0]==='BAD/USDT')throw Error('Missing live public instrument: BAD/USDT');return {...d,instruments:[added]};};
 const e=await expandDaily(d,['ADA/USDT','BAD/USDT'],5,collect);expect(e.data.instruments.slice(0,4)).toEqual(d.instruments);expect(e.excluded).toEqual([{symbol:'BAD/USDT',reason:'missing-live-instrument'}]);
 await expect(expandDaily(d,['ADA/USDT','BAD/USDT'],6,collect)).rejects.toThrow('Insufficient');await expect(expandDaily(d,['ADA/USDT'],5,async()=>{throw Error('network');})).rejects.toThrow('network');
 const changed=structuredClone(e);changed.data.instruments[0]!.days[0]!.volume++;expect(()=>validateExpansion(changed,d,['ADA/USDT','BAD/USDT'],5)).toThrow('Archived');
});
