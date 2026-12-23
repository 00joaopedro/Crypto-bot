import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {semanticHash} from './cost-experiments.js';
import {DAY,validateDailyData,type DailyData} from './momentum-100-data.js';
import {benchmark,features,type DailyCost} from './momentum-100-replay.js';
import {replayRotation,type Variant} from './rotation-100-replay.js';
import {screenMomentum} from './momentum-100-screen.js';
import {adaptiveSelector,regimeAt,type Regime} from './adaptive-100-policy.js';
import {expandDaily,validateExpansion,type Expansion} from './adaptive-100-data.js';

const [mode,priorPath,priorLedgerPath,sourceDir,outDir,...extra]=process.argv.slice(2);
if(!['--collect','--replay'].includes(mode??'')||!priorPath||!priorLedgerPath||!sourceDir||!outDir||resolve(sourceDir)===resolve(outDir)||extra.length)throw Error('Usage: adaptive-100-cli <--collect|--replay> <prior-source> <prior-ledger> <new-source-dir> <new-output-dir>');
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const raw=await readFile(new URL('../examples/adaptive-100.plan.json',import.meta.url)),planHash=sha(raw);
if(planHash!=='7d3acaff04daeac140a97b16884052d89ba64cbe48f6557ecccf72b19257ec84')throw Error('Frozen adaptive plan changed');
const plan=JSON.parse(raw.toString()),oldBytes=await readFile(new URL('../examples/momentum-100.plan.json',import.meta.url)),old=JSON.parse(oldBytes.toString());
if(sha(oldBytes)!==plan.capitalPlanSha256)throw Error('Prior capital/cost rules changed');
const prior:DailyData=JSON.parse(await readFile(priorPath,'utf8')),priorLedgerBytes=await readFile(priorLedgerPath);
if(semanticHash(prior)!==plan.priorSourceSha256||sha(priorLedgerBytes)!==plan.priorLedgerSha256)throw Error('Prior frozen evidence changed');
validateDailyData(prior,plan.development,old.universe);
const priorLedger=JSON.parse(priorLedgerBytes.toString());
const path=join(sourceDir,'expanded-daily.json');
let expansion:Expansion;
try{expansion=JSON.parse(await readFile(path,'utf8'));}
catch(e){if(mode!=='--collect'||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;expansion=await expandDaily(prior,plan.additionalUniverse,plan.minimumUniverse);await mkdir(sourceDir,{recursive:true});await writeFile(path,JSON.stringify(expansion)+'\n',{flag:'wx'});}
validateExpansion(expansion,prior,plan.additionalUniverse,plan.minimumUniverse);
await mkdir(outDir);
type Arm={name:string;universe:'original'|'expanded';slots:number;adaptive:boolean;correlation:boolean};
const costs=old.costs as DailyCost[],arms=plan.variants as Arm[];
const reset=(data:DailyData):DailyData=>{
 const window=old.development,offset=(Date.parse(window.startUtc)-Date.parse(data.window.startUtc))/DAY;
 const d={window,instruments:data.instruments.map(x=>({...x,days:x.days.slice(offset)}))};
 validateDailyData(d,window,d.instruments.map(x=>x.symbol));return d;
};
function regimeMetrics(data:DailyData,run:ReturnType<typeof replayRotation>){
 const totals=Object.fromEntries((['risk-on','neutral','risk-off'] as Regime[]).map(r=>[r,{days:0,netReturnUsdt:0,closedTrades:0,realizedPnlUsdt:0}])) as Record<Regime,{days:number;netReturnUsdt:number;closedTrades:number;realizedPnlUsdt:number}>;
 const warm=data.window.warmupDays,byDate=new Map<number,Regime>();
 for(let j=0;j<run.marks.length;j++){
  const i=warm+j-1,ranks=data.instruments.map(d=>{const feature=features(d.days,i);return {symbol:d.symbol,feature,score:feature.score};});
  const regime=regimeAt(data,ranks,i),m=totals[regime];
  byDate.set(data.instruments[0]!.days[i+1]!.timestamp,regime);
  m.days++;m.netReturnUsdt+=run.marks[j]!-(j?run.marks[j-1]!:run.initialUsdt);
 }
 for(const trade of run.trades){const m=totals[byDate.get(trade.exitTimestamp)!];m.closedTrades++;m.realizedPnlUsdt+=trade.netPnlUsdt;}
 return totals;
}
const evaluate=(name:string,base:DailyData,expanded:DailyData)=>{
 const benchmarks=costs.map(c=>({scenario:c.name,cash:benchmark(base,c,0),btc15:benchmark(base,c,15),btc100:benchmark(base,c,100)}));
 return {name,window:base.window,days:base.instruments[0]!.days.length-base.window.warmupDays,benchmarks,arms:arms.map(arm=>{
  const data=arm.universe==='original'?base:expanded;
  const variant:Variant={name:arm.name,intervalDays:7,slots:arm.slots,ranking:'r60',marketFilter:false,volBudget:.005};
  const runs=costs.map(c=>{
   const r=replayRotation(data,old.capital,c,variant,arm.adaptive?adaptiveSelector(data,arm.slots,arm.correlation):undefined);
   if(arm.name==='original-10-two'){
    const reference=priorLedger.windows.find((w:{name:string})=>w.name===name)?.variants.find((v:{variant:{name:string}})=>v.variant.name==='two-slots')?.runs.find((x:{scenario:string})=>x.scenario===c.name);
    if(!isDeepStrictEqual(r,reference))throw Error('Frozen two-slot control changed: '+name+' '+c.name);
   }
   if(r.maxConcurrent>arm.slots||r.maxEntryRiskRate>.01)throw Error('Shared position risk exceeded');
   return {...r,regimes:regimeMetrics(data,r)};
  });
  return {arm,runs,screen:screenMomentum(runs.map(r=>({...r,mode:'rotation' as const,openPosition:r.openPositions[0]??null})),benchmarks.map(b=>b.btc15))};
 })};
};
const full=evaluate('extended',prior,expansion.data),recent=evaluate('prior-reset',reset(prior),reset(expansion.data));
const decision=full.arms.map((v,i)=>({name:v.arm.name,adaptive:v.arm.adaptive,extendedPass:v.screen.passed,priorResetPositive:recent.arms[i]!.runs.every(r=>r.netReturnUsdt>0&&r.realizedPnlUsdt>0),adverseWithoutTop3:v.runs[1]!.realizedPnlWithoutTop3Usdt}));
const selected=decision.filter(d=>d.adaptive&&d.extendedPass&&d.priorResetPositive).sort((a,b)=>b.adverseWithoutTop3-a.adverseWithoutTop3)[0]?.name??null;
const report={protocol:plan.protocol,planSha256:planHash,sourceSha256:semanticHash(expansion),originalControlReproduced:true,coverage:expansion.data.instruments.map(d=>({symbol:d.symbol,days:d.days.length,rules:d.rules})),excluded:expansion.excluded,
 windows:[full,recent].map(w=>({...w,arms:w.arms.map(v=>({...v,runs:v.runs.map(({orders,trades,marks,...metrics})=>metrics)}))})),decision,selected,independentDataCollected:false,demoIntegrationApproved:false,realMoneyApproved:false,ordersSent:0,paidAiCalls:false,
 limitations:['Fixed currently chosen universe and coverage exclusions may produce survivorship bias.','Current rules proxy; fees on all except BTC ETH SOL not account confirmed.','Daily turnover proxy, historical open not order book, gaps/intraday DD not fully modeled.','Correlation of trailing historical log returns is not forecast or guarantee. Regime attribution uses previous daily information; selector rebalances weekly, exposures may persist between rebalances.','Overlapping prior reset is development, not independent; hosting/taxes excluded.']};
await writeFile(join(outDir,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
await writeFile(join(outDir,'ledgers.json'),JSON.stringify({windows:[full,recent]},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({source:report.sourceSha256,coverage:report.coverage.length,excluded:report.excluded,decision,selected,arms:full.arms.map(v=>({name:v.arm.name,runs:v.runs.map(r=>({scenario:r.scenario,closedTrades:r.closedTrades,netReturnUsdt:r.netReturnUsdt,profitFactor:r.profitFactor,maxDrawdownPercent:r.maxDrawdownPercent,maxConcurrent:r.maxConcurrent,withoutTop3:r.realizedPnlWithoutTop3Usdt,regimes:r.regimes}))}))}));
