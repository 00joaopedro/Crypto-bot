import { positionSize, type PositionSizingLimits } from './position-sizing.js';
import { quantizeQuantityDown } from './decimal-quantity.js';
import { floorTick,ceilTick } from './swing-v2-signals.js';
import { averageTrueRange } from './indicators.js';
import { tradeProfitConcentration } from './backtest-performance.js';
import { DAY, type DailyData, type DailyRules } from './momentum-100-data.js';
import type {Candle} from './types.js';
export type DailyCost={name:string;feeRate:number;slippageRate:number;spreadRate:number};
export type DailyCapital=PositionSizingLimits&{bankUsdt:number;lotCeilingUsdt:number;dailyVolatilityBudget:number;maxDrawdownHalt:number;maxPositions:number};
export type Mode='temporal'|'rotation';
export const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
export function sampleSd(xs:number[]){const m=mean(xs);return xs.length>1?Math.sqrt(xs.reduce((a,b)=>a+(b-m)**2,0)/(xs.length-1)):0;}
const friction=(c:DailyCost)=>(1+c.slippageRate)*(1+c.spreadRate/2)-1;
export function features(days:Candle[],index:number){
 if(index<120||index>=days.length)throw Error('Incomplete closed history');
 const price=days[index]!.close,returns=[20,60,120].map(n=>Math.log(price/days[index-n]!.close));
 const vol=sampleSd(Array.from({length:60},(_,k)=>Math.log(days[index-k]!.close/days[index-k-1]!.close)));
 const score=vol>0?mean(returns.map((r,i)=>r/(vol*Math.sqrt([20,60,120][i]!)))):0;
 return {score,vol,price,return20:Math.expm1(returns[0]!),return60:Math.expm1(returns[1]!),temporal:vol>0&&score>0&&returns.filter(r=>r>0).length>=2,rotation:vol>0&&returns[0]!>0&&returns[1]!>0,atr:averageTrueRange(days.slice(0,index+1),14)};
}
export function selectDaily(mode:Mode,ranked:{symbol:string;feature:ReturnType<typeof features>}[],current:string|null,monday:boolean){
 if(mode==='rotation'&&!monday)return current;
 const eligible=ranked.filter(x=>x.feature[mode]).sort((a,b)=>mode==='temporal'?b.feature.score-a.feature.score:b.feature.return60-a.feature.return60);
 const incumbent=ranked.find(x=>x.symbol===current);
 if(incumbent?.feature[mode]){
  if(mode==='temporal'||!eligible[0]||eligible[0].feature.return60-incumbent.feature.return60<=.05)return current;
 }
 return eligible[0]?.symbol??null;
}
export const entryPrice=(price:number,r:DailyRules,c:DailyCost)=>ceilTick(price*(1+friction(c)),r.priceTick);
export const exitPrice=(price:number,r:DailyRules,c:DailyCost)=>floorTick(price*(1-friction(c)),r.priceTick);
export function buyInventory(budget:number,price:number,r:DailyRules,c:DailyCost){
 if(budget<=0||price<=0)return null;
 const q=quantizeQuantityDown(budget,price,r.quantityStep);
 if(q.quantity<r.minimumQuantity)return null;
 const net=quantizeQuantityDown(q.quantity*(1-c.feeRate),1,r.quantityStep).quantity;
 if(net<r.minimumQuantity)return null;
 return {cost:q.notional,quantity:net,feeUsdt:q.notional*c.feeRate,dustQuantity:q.quantity*(1-c.feeRate)-net,entryPrice:price};
}
export const sellInventory=(quantity:number,price:number,c:DailyCost)=>({net:quantity*price*(1-c.feeRate),feeUsdt:quantity*price*c.feeRate});
type Held=NonNullable<ReturnType<typeof buyInventory>>&{symbol:string;stop:number;entryTimestamp:number};
type Trade={symbol:string;entryTimestamp:number;exitTimestamp:number;entryPrice:number;exitPrice:number;entryNotionalUsdt:number;netPnlUsdt:number;feesUsdt:number;reason:string;stop:number;dustQuantity:number};
function summary(trades:Trade[]){
 const wins=trades.filter(t=>t.netPnlUsdt>0),positive=wins.reduce((s,t)=>s+t.netPnlUsdt,0),negative=-trades.filter(t=>t.netPnlUsdt<0).reduce((s,t)=>s+t.netPnlUsdt,0),net=positive-negative;
 return {closedTrades:trades.length,realizedPnlUsdt:net,profitFactor:negative>0?positive/negative:null,profitFactorKind:negative>0?'finite':positive>0?'unbounded':'undefined',expectancyUsdt:trades.length?net/trades.length:null,winRatePercent:trades.length?100*wins.length/trades.length:null,...tradeProfitConcentration(trades.map(t=>t.netPnlUsdt),positive,net)};
}
export function drawdown(marks:number[],initial:number){let peak=initial,max=0;for(const m of marks){peak=Math.max(peak,m);max=Math.max(max,(peak-m)/peak*100);}return max;}
function blockRanges(n:number){return [0,1,2].map(b=>({start:Math.floor(b*n/3),end:Math.floor((b+1)*n/3)}));}
export function replayDaily(data:DailyData,capital:DailyCapital,c:DailyCost,mode:Mode){
 const warm=data.window.warmupDays,n=data.instruments[0]!.days.length,bySymbol=new Map(data.instruments.map(d=>[d.symbol,d]));
 let cash=capital.bankUsdt,equity=cash,peak=cash,held:Held|null=null,halt=false,fees=0,investedDays=0;
 const trades:Trade[]=[],orders:Held[]=[],marks:number[]=[],rejects:Record<string,number>={};
 const reject=(s:string)=>{rejects[s]=(rejects[s]??0)+1;};
 const sell=(raw:number,time:number,reason:string)=>{
  if(!held)throw Error('No inventory');const p=held,r=bySymbol.get(p.symbol)!.rules,price=exitPrice(raw,r,c),out=sellInventory(p.quantity,price,c);
  cash+=out.net;fees+=out.feeUsdt;trades.push({symbol:p.symbol,entryTimestamp:p.entryTimestamp,exitTimestamp:time,entryPrice:p.entryPrice,exitPrice:price,entryNotionalUsdt:p.cost,netPnlUsdt:out.net-p.cost,feesUsdt:p.feeUsdt+out.feeUsdt,reason,stop:p.stop,dustQuantity:p.dustQuantity});held=null;
 };
 for(let i=warm;i<n;i++){
  const date=data.instruments[0]!.days[i]!.timestamp,monday=new Date(date).getUTCDay()===1,startedHeld=held!==null;
  if((peak-equity)/peak>=capital.maxDrawdownHalt)halt=true;
  const ranks=data.instruments.map(d=>({symbol:d.symbol,feature:features(d.days,i-1)}));
  const wanted=selectDaily(mode,ranks,held?.symbol??null,monday);
  if(held){
   const bar=bySymbol.get(held.symbol)!.days[i]!;
   if(bar.open<=held.stop)sell(bar.open,date,'STOP_GAP');
   else if(halt||wanted!==held.symbol)sell(bar.open,date,halt?'DRAWDOWN_HALT':'SIGNAL_EXIT');
  }
  if(!startedHeld&&!held&&!halt&&wanted){
   const d=bySymbol.get(wanted)!,bar=d.days[i]!,f=ranks.find(r=>r.symbol===wanted)!.feature;
   const stopRate=Math.max(.08,3*f.atr/f.price);
   if(stopRate>.35||f.vol<=0)reject('risk_amplitude');
   else{
    const price=entryPrice(bar.open,d.rules,c),stop=floorTick(price*(1-stopRate),d.rules.priceTick);
    const budget=Math.min(capital.dailyVolatilityBudget*cash/f.vol,positionSize({limits:capital,equity:cash,free:cash,exposure:0,altExposure:0,symbolExposure:0,altcoin:wanted!=='BTC/USDT',ceiling:capital.lotCeilingUsdt,stopRate:1-stop/price,fee:c.feeRate,slippage:friction(c),liquidity:1000}));
    const bought=buyInventory(budget,price,d.rules,c);
    if(!bought)reject('minimum_or_size');
    else if(bought.cost-sellInventory(bought.quantity,exitPrice(stop,d.rules,c),c).net>cash*capital.riskPerTrade)reject('net_stop_risk');
    else{held={...bought,symbol:wanted,stop,entryTimestamp:date};cash-=bought.cost;fees+=bought.feeUsdt;orders.push({...held});}
   }
  }
  if(held){investedDays++;const bar=bySymbol.get(held.symbol)!.days[i]!;if(bar.low<=held.stop)sell(Math.min(bar.open,held.stop),date,'STOP_LOSS');}
  equity=cash;
  if(held){const d=bySymbol.get(held.symbol)!;equity+=sellInventory(held.quantity,exitPrice(d.days[i]!.close,d.rules,c),c).net;}
  marks.push(equity);peak=Math.max(peak,equity);
 }
 const blocks=blockRanges(marks.length).map(({start,end},i)=>({block:i+1,days:end-start,netReturnUsdt:marks[end-1]!-(start?marks[start-1]!:capital.bankUsdt),...summary(trades.filter(t=>t.exitTimestamp>=data.instruments[0]!.days[warm+start]!.timestamp&&t.exitTimestamp<data.instruments[0]!.days[warm+end-1]!.timestamp+DAY))}));
 return {mode,scenario:c.name,initialUsdt:capital.bankUsdt,finalEquityUsdt:equity,netReturnUsdt:equity-capital.bankUsdt,returnPercent:100*(equity/capital.bankUsdt-1),maxDrawdownPercent:drawdown(marks,capital.bankUsdt),...summary(trades),feesUsdt:fees,ordersPlaced:orders.length,investedDays,exposureDaysPercent:100*investedDays/marks.length,halted:halt,openPosition:held,blocks,bySymbol:data.instruments.map(d=>({symbol:d.symbol,...summary(trades.filter(t=>t.symbol===d.symbol))})),rejects,hostingBreakEvenUsdtPer30Days:(equity-capital.bankUsdt)*30/marks.length,orders,trades,marks};
}
export function benchmark(data:DailyData,c:DailyCost,allocation:number){
 const bank=100,d=data.instruments.find(d=>d.symbol==='BTC/USDT')!,days=d.days.slice(data.window.warmupDays);
 const buy=allocation>0?buyInventory(allocation,entryPrice(days[0]!.open,d.rules,c),d.rules,c):null;
 if(allocation>0&&!buy)throw Error('BTC benchmark cannot satisfy minimum');
 const marks=days.map(b=>buy?bank-buy.cost+sellInventory(buy.quantity,exitPrice(b.close,d.rules,c),c).net:bank);
 return {allocationUsdt:allocation,netReturnUsdt:marks.at(-1)!-bank,maxDrawdownPercent:drawdown(marks,bank)};
}
