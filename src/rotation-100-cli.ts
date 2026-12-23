import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {semanticHash} from './cost-experiments.js';
import {validateDailyData,type DailyData} from './momentum-100-data.js';
import {collectRotationPrefix} from './rotation-100-data.js';
import {replayRotation,type Variant} from './rotation-100-replay.js';
import {benchmark,replayDaily,type DailyCost} from './momentum-100-replay.js';
import {screenMomentum} from './momentum-100-screen.js';
const [mode,priorPath,sourceDir,outDir,...extra]=process.argv.slice(2);
if(!['--collect','--replay'].includes(mode??'')||!priorPath||!sourceDir||!outDir||resolve(sourceDir)===resolve(outDir)||extra.length)throw Error('Usage: rotation-100-cli <--collect|--replay> <prior-source-file> <new-source-dir> <new-output-dir>');
const bytes=await readFile(new URL('../examples/rotation-100.plan.json',import.meta.url)),sha=createHash('sha256').update(bytes).digest('hex');
if(sha!=='ac4ef9565f8cfe6d40f26c24319a0f3885753b30f923760af081576c5c84d441')throw Error('Frozen rotation plan changed');
const plan=JSON.parse(bytes.toString()),oldBytes=await readFile(new URL('../examples/momentum-100.plan.json',import.meta.url)),old=JSON.parse(oldBytes.toString());
if(createHash('sha256').update(oldBytes).digest('hex')!==plan.priorPlanSha256)throw Error('Prior plan changed');
const prior:DailyData=JSON.parse(await readFile(priorPath,'utf8'));
if(semanticHash(prior)!==plan.priorSourceSha256)throw Error('Prior daily source changed');
validateDailyData(prior,old.development,old.universe);
await mkdir(outDir);const path=join(sourceDir,'extended-daily.json');let extended:DailyData;
try{extended=JSON.parse(await readFile(path,'utf8'));}
catch(e){if(mode!=='--collect'||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;await mkdir(sourceDir,{recursive:true});extended=await collectRotationPrefix(prior,plan.extended);await writeFile(path,JSON.stringify(extended)+'\n',{flag:'wx'});}
validateDailyData(extended,plan.extended,old.universe);
for(let i=0;i<prior.instruments.length;i++){const a=prior.instruments[i]!,b=extended.instruments[i]!;if(!isDeepStrictEqual(a.rules,b.rules)||!isDeepStrictEqual(a.days,b.days.slice(-a.days.length)))throw Error('Archived overlap changed');}
const costs=old.costs as DailyCost[],variants=plan.variants as Variant[],reference=variants[0]!;
for(const c of costs){
 const a=replayDaily(prior,old.capital,c,'rotation'),b=replayRotation(prior,old.capital,c,reference);
 if(!isDeepStrictEqual(a.marks,b.marks)||!isDeepStrictEqual(a.trades,b.trades)||!isDeepStrictEqual(a.orders,b.orders.map(({initialRiskUsdt,...p})=>p))||a.feesUsdt!==b.feesUsdt||!isDeepStrictEqual(a.rejects,b.rejects))throw Error('Prior rotation control changed: '+c.name);
}
const evaluate=(name:string,data:DailyData)=>{
 const benchmarks=costs.map(c=>({scenario:c.name,cash:benchmark(data,c,0),btc15:benchmark(data,c,15),btc100:benchmark(data,c,100)}));
 return {name,window:data.window,days:data.instruments[0]!.days.length-data.window.warmupDays,benchmarks,variants:variants.map(v=>{
  const runs=costs.map(c=>replayRotation(data,old.capital,c,v));
  const screen=screenMomentum(runs.map(r=>({...r,mode:'rotation' as const,openPosition:r.openPositions[0]??null})),benchmarks.map(b=>b.btc15));
  return {variant:v,runs,screen};
 })};
};
const full=evaluate('extended',extended),recent=evaluate('prior-reset',prior);
const decision=full.variants.map((v,i)=>({name:v.variant.name,extendedPass:v.screen.passed,recentPositive:recent.variants[i]!.runs.every(r=>r.netReturnUsdt>0&&r.realizedPnlUsdt>0),adverseWithoutTop3:v.runs[1]!.realizedPnlWithoutTop3Usdt}));
const selected=decision.filter(d=>d.extendedPass&&d.recentPositive).sort((a,b)=>b.adverseWithoutTop3-a.adverseWithoutTop3)[0]?.name??null;
const report={protocol:plan.protocol,planSha256:sha,priorSourceSha256:plan.priorSourceSha256,extendedSourceSha256:semanticHash(extended),originalControlReproduced:true,coverage:extended.instruments.map(d=>({symbol:d.symbol,days:d.days.length,rules:d.rules})),windows:[full,recent].map(w=>({...w,variants:w.variants.map(v=>({...v,runs:v.runs.map(({orders,trades,marks,...metrics})=>metrics)}))})),decision,selected,independentDataCollected:false,demoIntegrationApproved:false,realMoneyApproved:false,ordersSent:0,paidAiCalls:false,limitations:['Fixed current universe survivorship bias, current dated precision proxies, 7 fees unverified.','Both windows are development; prior data included in extended, no independent evidence.','Daily open and stop gap proxies, no native fills; drawdown daily only.','Fees and execution friction included, hosting and taxes excluded; not guaranteed gains.','Two-slot entry exposure/risk caps are not continual mark-to-market exposure limits.']};
await writeFile(join(outDir,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
await writeFile(join(outDir,'ledgers.json'),JSON.stringify({windows:[full,recent]},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({source:report.extendedSourceSha256,decision,selected,windows:report.windows.map(w=>({name:w.name,benchmarks:w.benchmarks,variants:w.variants.map(v=>({name:v.variant.name,runs:v.runs.map(r=>({scenario:r.scenario,closedTrades:r.closedTrades,netReturnUsdt:r.netReturnUsdt,profitFactor:r.profitFactor,maxDrawdownPercent:r.maxDrawdownPercent,withoutTop3:r.realizedPnlWithoutTop3Usdt}))}))}))}));
