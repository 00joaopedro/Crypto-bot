import {positionSize} from './position-sizing.js';
import {floorTick} from './swing-v2-signals.js';
import {tradeProfitConcentration} from './backtest-performance.js';
import {DAY,type DailyData} from './momentum-100-data.js';
import {features,entryPrice,exitPrice,buyInventory,sellInventory,drawdown,mean,type DailyCost,type DailyCapital} from './momentum-100-replay.js';
export type Variant={name:string;intervalDays:number;slots:number;ranking:'r60'|'mixed';marketFilter:boolean;volBudget:number};
export type Rank={symbol:string;score:number;feature:ReturnType<typeof features>};
type Held=NonNullable<ReturnType<typeof buyInventory>>&{symbol:string;stop:number;entryTimestamp:number;initialRiskUsdt:number};
type Trade={symbol:string;entryTimestamp:number;exitTimestamp:number;entryPrice:number;exitPrice:number;entryNotionalUsdt:number;netPnlUsdt:number;feesUsdt:number;reason:string;stop:number;dustQuantity:number};
export function rebalanceDate(date:number,interval:number){return (date-Date.UTC(2024,0,1))%(interval*DAY)===0;}
export function rotationSelection(ranks:Rank[],incumbents:string[],slots:number,rebalance:boolean,marketOK:boolean){
 if(!rebalance)return incumbents;
 if(!marketOK)return [];
 const eligible=ranks.filter(r=>r.feature.rotation).sort((a,b)=>b.score-a.score);
 const retained=incumbents.filter(s=>eligible.some(r=>r.symbol===s));
 // Fill vacant seats, then test replacements against the weakest retained rank.
 const chosen=[...retained];
 for(const r of eligible){if(chosen.length>=slots)break;if(!chosen.includes(r.symbol))chosen.push(r.symbol);}
 for(const r of eligible){
  if(chosen.includes(r.symbol))continue;
  const weakest=[...chosen].sort((a,b)=>eligible.find(x=>x.symbol===a)!.score-eligible.find(x=>x.symbol===b)!.score)[0];
  if(weakest&&r.score-eligible.find(x=>x.symbol===weakest)!.score>.05){chosen.splice(chosen.indexOf(weakest),1,r.symbol);}
 }
 return chosen.sort((a,b)=>eligible.findIndex(x=>x.symbol===a)-eligible.findIndex(x=>x.symbol===b));
}
function metrics(trades:Trade[]){
 const wins=trades.filter(t=>t.netPnlUsdt>0),positive=wins.reduce((s,t)=>s+t.netPnlUsdt,0),negative=-trades.filter(t=>t.netPnlUsdt<0).reduce((s,t)=>s+t.netPnlUsdt,0),net=positive-negative;
 return {closedTrades:trades.length,realizedPnlUsdt:net,profitFactor:negative>0?positive/negative:null,profitFactorKind:negative>0?'finite':positive>0?'unbounded':'undefined',expectancyUsdt:trades.length?net/trades.length:null,winRatePercent:trades.length?100*wins.length/trades.length:null,...tradeProfitConcentration(trades.map(t=>t.netPnlUsdt),positive,net)};
}
/** Optional offline selector: receives only index of last completed day. Legacy default is unchanged. */
export type RotationSelector=(ranks:Rank[],incumbents:string[],closedIndex:number)=>string[];
export function replayRotation(data:DailyData,capital:DailyCapital,c:DailyCost,v:Variant,selector?:RotationSelector){
 const warm=data.window.warmupDays,n=data.instruments[0]!.days.length,bySymbol=new Map(data.instruments.map(d=>[d.symbol,d])),btc=bySymbol.get('BTC/USDT')!;
 const held=new Map<string,Held>(),trades:Trade[]=[],orders:Held[]=[],marks:number[]=[],rejects:Record<string,number>={};
 let cash=capital.bankUsdt,equity=cash,peak=cash,halted=false,fees=0,investedDays=0,maxConcurrent=0,maxEntryRiskRate=0;
 const reject=(s:string)=>{rejects[s]=(rejects[s]??0)+1;};
 const sell=(p:Held,raw:number,time:number,reason:string)=>{
  const d=bySymbol.get(p.symbol)!,price=exitPrice(raw,d.rules,c),out=sellInventory(p.quantity,price,c);
  cash+=out.net;fees+=out.feeUsdt;trades.push({symbol:p.symbol,entryTimestamp:p.entryTimestamp,exitTimestamp:time,entryPrice:p.entryPrice,exitPrice:price,entryNotionalUsdt:p.cost,netPnlUsdt:out.net-p.cost,feesUsdt:p.feeUsdt+out.feeUsdt,reason,stop:p.stop,dustQuantity:p.dustQuantity});held.delete(p.symbol);
 };
 for(let i=warm;i<n;i++){
  const date=btc.days[i]!.timestamp,scheduled=rebalanceDate(date,v.intervalDays),started=new Set(held.keys()),freeSlots=v.slots-started.size;
  if((peak-equity)/peak>=capital.maxDrawdownHalt)halted=true;
  const ranks=data.instruments.map(d=>{const f=features(d.days,i-1);return {symbol:d.symbol,feature:f,score:v.ranking==='mixed'?(f.return20+f.return60)/2:f.return60};});
  const bf=ranks.find(r=>r.symbol==='BTC/USDT')!.feature,marketOK=!v.marketFilter||(bf.return60>0&&bf.price>mean(btc.days.slice(i-100,i).map(b=>b.close)));
  const wanted=selector&&scheduled?selector(ranks,[...held.keys()],i-1):rotationSelection(ranks,[...held.keys()],v.slots,scheduled,marketOK);
  if(wanted.length>v.slots||new Set(wanted).size!==wanted.length||wanted.some(s=>!bySymbol.has(s)))throw Error('Invalid rotation selection');
  for(const p of [...held.values()]){
   const bar=bySymbol.get(p.symbol)!.days[i]!;
   if(bar.open<=p.stop)sell(p,bar.open,date,'STOP_GAP');
   else if(halted||!wanted.includes(p.symbol))sell(p,bar.open,date,halted?'DRAWDOWN_HALT':'SIGNAL_EXIT');
  }
  let entered=0;
  if(scheduled&&!halted)for(const symbol of wanted){
   if(entered>=freeSlots||held.size>=v.slots)break;
   if(held.has(symbol)||started.has(symbol))continue;
   const d=bySymbol.get(symbol)!,bar=d.days[i]!,f=ranks.find(x=>x.symbol===symbol)!.feature,stopRate=Math.max(.08,3*f.atr/f.price);
   if(stopRate>.35||f.vol<=0){reject('risk_amplitude');continue;}
   const price=entryPrice(bar.open,d.rules,c),stop=floorTick(price*(1-stopRate),d.rules.priceTick);
   const existing=[...held.values()].map(p=>({p,mark:sellInventory(p.quantity,exitPrice(bySymbol.get(p.symbol)!.days[i]!.open,bySymbol.get(p.symbol)!.rules,c),c).net}));
   const exposure=existing.reduce((s,x)=>s+x.mark,0),altExposure=existing.filter(x=>x.p.symbol!=='BTC/USDT').reduce((s,x)=>s+x.mark,0),openEquity=cash+exposure,priorRisk=existing.reduce((s,x)=>s+x.p.initialRiskUsdt,0);
   const limits={...capital,riskPerTrade:capital.riskPerTrade/v.slots,maxSymbolExposure:capital.maxSymbolExposure/v.slots,maxAltExposure:capital.maxAltExposure};
   const fcost=(1+c.slippageRate)*(1+c.spreadRate/2)-1;
   const budget=Math.min(v.volBudget*openEquity/(v.slots*f.vol),symbol==='BTC/USDT'?Infinity:capital.maxAltExposure*openEquity/v.slots,positionSize({limits,equity:openEquity,free:cash,exposure,altExposure,symbolExposure:0,altcoin:symbol!=='BTC/USDT',ceiling:capital.lotCeilingUsdt,stopRate:1-stop/price,fee:c.feeRate,slippage:fcost,liquidity:1000}));
   const bought=buyInventory(budget,price,d.rules,c);
   if(!bought){reject('minimum_or_size');continue;}
   const initialRiskUsdt=bought.cost-sellInventory(bought.quantity,exitPrice(stop,d.rules,c),c).net;
   if(initialRiskUsdt>openEquity*limits.riskPerTrade||priorRisk+initialRiskUsdt>openEquity*capital.riskPerTrade){reject('net_stop_risk');continue;}
   const p={...bought,symbol,stop,entryTimestamp:date,initialRiskUsdt};
   cash-=p.cost;fees+=p.feeUsdt;held.set(symbol,p);orders.push({...p});entered++;maxEntryRiskRate=Math.max(maxEntryRiskRate,(priorRisk+initialRiskUsdt)/openEquity);
  }
  maxConcurrent=Math.max(maxConcurrent,held.size);
  if(held.size)investedDays++;
  for(const p of [...held.values()]){const bar=bySymbol.get(p.symbol)!.days[i]!;if(bar.low<=p.stop)sell(p,Math.min(bar.open,p.stop),date,'STOP_LOSS');}
  equity=cash;
  for(const p of held.values()){const d=bySymbol.get(p.symbol)!;equity+=sellInventory(p.quantity,exitPrice(d.days[i]!.close,d.rules,c),c).net;}
  marks.push(equity);peak=Math.max(peak,equity);
 }
 const block=(start:number,end:number)=>({days:end-start,netReturnUsdt:marks[end-1]!-(start?marks[start-1]!:capital.bankUsdt),...metrics(trades.filter(t=>t.exitTimestamp>=btc.days[warm+start]!.timestamp&&t.exitTimestamp<btc.days[warm+end-1]!.timestamp+DAY))});
 const blocks=[0,1,2].map(b=>({block:b+1,...block(Math.floor(b*marks.length/3),Math.floor((b+1)*marks.length/3))}));
 const annual=[];let start=0;
 for(let i=1;i<=marks.length;i++){if(i===marks.length||new Date(btc.days[warm+i]!.timestamp).getUTCFullYear()!==new Date(btc.days[warm+start]!.timestamp).getUTCFullYear()){annual.push({year:new Date(btc.days[warm+start]!.timestamp).getUTCFullYear(),...block(start,i)});start=i;}}
 return {mode:'rotation',scenario:c.name,initialUsdt:capital.bankUsdt,finalEquityUsdt:equity,netReturnUsdt:equity-capital.bankUsdt,returnPercent:100*(equity/capital.bankUsdt-1),maxDrawdownPercent:drawdown(marks,capital.bankUsdt),...metrics(trades),feesUsdt:fees,ordersPlaced:orders.length,investedDays,exposureDaysPercent:100*investedDays/marks.length,halted,openPositions:[...held.values()],blocks,annual,bySymbol:data.instruments.map(d=>({symbol:d.symbol,...metrics(trades.filter(t=>t.symbol===d.symbol))})),rejects,hostingBreakEvenUsdtPer30Days:(equity-capital.bankUsdt)*30/marks.length,maxConcurrent,maxEntryRiskRate,orders,trades,marks};
}
