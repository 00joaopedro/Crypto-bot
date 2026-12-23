import {positionSize} from './position-sizing.js';
import {floorTick} from './swing-v2-signals.js';
import {tradeProfitConcentration} from './backtest-performance.js';
import {DAY,type DailyData} from './momentum-100-data.js';
import {features,entryPrice,exitPrice,buyInventory,sellInventory,drawdown,type DailyCost,type DailyCapital} from './momentum-100-replay.js';
import {regimeAt,type Regime} from './adaptive-100-policy.js';
import {rangeSignal,marketAllows,intradayExit,type Arm,type RangeSignal} from './range-100-signals.js';
type Held=NonNullable<ReturnType<typeof buyInventory>>&{symbol:string;entryTimestamp:number;stop:number;target:number;low:number;initialRiskUsdt:number};
type Trade={symbol:string;entryTimestamp:number;exitTimestamp:number;entryPrice:number;exitPrice:number;entryNotionalUsdt:number;netPnlUsdt:number;feesUsdt:number;reason:string;stop:number;target:number};
function metrics(trades:Trade[]){
 const wins=trades.filter(t=>t.netPnlUsdt>0),positive=wins.reduce((s,t)=>s+t.netPnlUsdt,0),negative=-trades.filter(t=>t.netPnlUsdt<0).reduce((s,t)=>s+t.netPnlUsdt,0),net=positive-negative;
 return {closedTrades:trades.length,realizedPnlUsdt:net,profitFactor:negative>0?positive/negative:null,profitFactorKind:negative>0?'finite':positive>0?'unbounded':'undefined',expectancyUsdt:trades.length?net/trades.length:null,winRatePercent:trades.length?100*wins.length/trades.length:null,...tradeProfitConcentration(trades.map(t=>t.netPnlUsdt),positive,net)};
}
export function plannedRange(s:RangeSignal,rawOpen:number,r:DailyData['instruments'][number]['rules'],c:DailyCost){
 const price=entryPrice(rawOpen,r,c),stop=floorTick(s.stop,r.priceTick),target=floorTick(s.target,r.priceTick),distance=1-stop/price;
 if(stop<=0||rawOpen<=stop||rawOpen>=target||price>=target||distance<.02||distance>.20)return null;
 // Ranking proxy for one base unit; realized size-specific rounding rechecked below.
 const received=1-c.feeRate,loss=price-sellInventory(received,exitPrice(stop,r,c),c).net,reward=sellInventory(received,exitPrice(target,r,c),c).net-price;
 if(loss<=0||reward/loss<1.5)return null;
 return {price,stop,target,distance,rr:reward/loss};
}
export function replayRange(data:DailyData,capital:DailyCapital,c:DailyCost,arm:Arm){
 const bySymbol=new Map(data.instruments.map(d=>[d.symbol,d])),btc=bySymbol.get('BTC/USDT')!,warm=data.window.warmupDays,n=btc.days.length,slots=2;
 const held=new Map<string,Held>(),orders:Held[]=[],trades:Trade[]=[],marks:number[]=[],rejects:Record<string,number>={},regimes:Regime[]=[];
 let cash=capital.bankUsdt,equity=cash,peak=cash,halted=false,fees=0,investedDays=0,maxConcurrent=0,maxEntryRiskRate=0,signals=0;
 const reject=(s:string)=>{rejects[s]=(rejects[s]??0)+1;};
 const sell=(p:Held,raw:number,time:number,reason:string)=>{
  const d=bySymbol.get(p.symbol)!,price=exitPrice(raw,d.rules,c),out=sellInventory(p.quantity,price,c);
  cash+=out.net;fees+=out.feeUsdt;
  trades.push({symbol:p.symbol,entryTimestamp:p.entryTimestamp,exitTimestamp:time,entryPrice:p.entryPrice,exitPrice:price,entryNotionalUsdt:p.cost,netPnlUsdt:out.net-p.cost,feesUsdt:p.feeUsdt+out.feeUsdt,reason,stop:p.stop,target:p.target});held.delete(p.symbol);
 };
 for(let i=warm;i<n;i++){
  const date=btc.days[i]!.timestamp,started=new Set(held.keys()),freeSlots=slots-started.size;
  if((peak-equity)/peak>=capital.maxDrawdownHalt)halted=true;
  const ranks=data.instruments.map(d=>{const feature=features(d.days,i-1);return {symbol:d.symbol,feature,score:feature.score};});
  const regime=regimeAt(data,ranks,i-1),bf=ranks.find(r=>r.symbol==='BTC/USDT')!.feature,allowed=marketAllows(arm,regime,bf.return20,ranks.filter(r=>r.feature.rotation).length/ranks.length);
  regimes.push(regime);
  for(const p of [...held.values()]){
   const d=bySymbol.get(p.symbol)!,bar=d.days[i]!;
   if(bar.open<=p.stop)sell(p,bar.open,date,'STOP_GAP');
   else if(bar.open>=p.target)sell(p,p.target,date,'TARGET_GAP');
   else if(halted||!allowed||d.days[i-1]!.close<p.low||(date-p.entryTimestamp)/DAY>=10)sell(p,bar.open,date,halted?'DRAWDOWN_HALT':!allowed?'REGIME_EXIT':d.days[i-1]!.close<p.low?'BOX_BREAK':'TIME_EXIT');
  }
  const candidates=data.instruments.flatMap(d=>{
   if(started.has(d.symbol))return [];
   const s=rangeSignal(d.days,i-1);if(!s)return [];
   signals++;if(!allowed){reject('market_gate');return [];}
   const p=plannedRange(s,d.days[i]!.open,d.rules,c);if(!p){reject('net_reward_risk_or_gap');return [];}
   return [{d,s,p}];
  }).sort((a,b)=>b.p.rr-a.p.rr);
  let entered=0;
  if(!halted&&allowed)for(const {d,s,p} of candidates){
   if(entered>=freeSlots||held.size>=slots){reject('slot_limit');continue;}
   const existing=[...held.values()].map(x=>({p:x,mark:sellInventory(x.quantity,exitPrice(bySymbol.get(x.symbol)!.days[i]!.open,bySymbol.get(x.symbol)!.rules,c),c).net}));
   const exposure=existing.reduce((v,x)=>v+x.mark,0),altExposure=existing.filter(x=>x.p.symbol!=='BTC/USDT').reduce((v,x)=>v+x.mark,0),openEquity=cash+exposure,priorRisk=existing.reduce((v,x)=>v+x.p.initialRiskUsdt,0);
   const limits={...capital,riskPerTrade:capital.riskPerTrade/slots,maxSymbolExposure:capital.maxSymbolExposure/slots};
   const budget=Math.min(capital.dailyVolatilityBudget*openEquity/(slots*s.vol),d.symbol==='BTC/USDT'?Infinity:capital.maxAltExposure*openEquity/slots,positionSize({limits,equity:openEquity,free:cash,exposure,altExposure,symbolExposure:0,altcoin:d.symbol!=='BTC/USDT',ceiling:capital.lotCeilingUsdt,stopRate:p.distance,fee:c.feeRate,slippage:(1+c.slippageRate)*(1+c.spreadRate/2)-1,liquidity:1000}));
   const bought=buyInventory(budget,p.price,d.rules,c);
   if(!bought){reject('minimum_or_size');continue;}
   const loss=bought.cost-sellInventory(bought.quantity,exitPrice(p.stop,d.rules,c),c).net,reward=sellInventory(bought.quantity,exitPrice(p.target,d.rules,c),c).net-bought.cost;
   if(loss<=0||reward/loss<1.5){reject('rounded_reward_risk');continue;}
   if(loss>limits.riskPerTrade*openEquity||priorRisk+loss>capital.riskPerTrade*openEquity){reject('net_stop_risk');continue;}
   const position={...bought,symbol:d.symbol,entryTimestamp:date,stop:p.stop,target:p.target,low:s.low,initialRiskUsdt:loss};
   cash-=bought.cost;fees+=bought.feeUsdt;held.set(d.symbol,position);orders.push({...position});entered++;maxEntryRiskRate=Math.max(maxEntryRiskRate,(priorRisk+loss)/openEquity);
  }
  maxConcurrent=Math.max(maxConcurrent,held.size);if(held.size)investedDays++;
  for(const p of [...held.values()]){const hit=intradayExit(bySymbol.get(p.symbol)!.days[i]!,p.stop,p.target);if(hit)sell(p,hit.price,date,hit.reason);}
  equity=cash;for(const p of held.values()){const d=bySymbol.get(p.symbol)!;equity+=sellInventory(p.quantity,exitPrice(d.days[i]!.close,d.rules,c),c).net;}
  marks.push(equity);peak=Math.max(peak,equity);
 }
 const block=(start:number,end:number)=>({days:end-start,netReturnUsdt:marks[end-1]!-(start?marks[start-1]!:capital.bankUsdt),...metrics(trades.filter(t=>t.exitTimestamp>=btc.days[warm+start]!.timestamp&&t.exitTimestamp<btc.days[warm+end-1]!.timestamp+DAY))});
 const blocks=[0,1,2].map(b=>({block:b+1,...block(Math.floor(b*marks.length/3),Math.floor((b+1)*marks.length/3))}));
 const byRegime=(['risk-on','neutral','risk-off'] as Regime[]).map(regime=>({regime,days:regimes.filter(x=>x===regime).length,netReturnUsdt:marks.reduce((s,m,j)=>s+(regimes[j]===regime?m-(j?marks[j-1]!:capital.bankUsdt):0),0),...metrics(trades.filter(t=>regimes[(t.exitTimestamp-btc.days[warm]!.timestamp)/DAY]===regime))}));
 return {mode:'range' as const,scenario:c.name,initialUsdt:capital.bankUsdt,finalEquityUsdt:equity,netReturnUsdt:equity-capital.bankUsdt,returnPercent:100*(equity/capital.bankUsdt-1),maxDrawdownPercent:drawdown(marks,capital.bankUsdt),...metrics(trades),feesUsdt:fees,ordersPlaced:orders.length,investedDays,exposureDaysPercent:100*investedDays/marks.length,halted,openPositions:[...held.values()],blocks,bySymbol:data.instruments.map(d=>({symbol:d.symbol,...metrics(trades.filter(t=>t.symbol===d.symbol))})),byRegime,rejects,signals,hostingBreakEvenUsdtPer30Days:(equity-capital.bankUsdt)*30/marks.length,maxConcurrent,maxEntryRiskRate,orders,trades,marks};
}
