import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {semanticHash} from './cost-experiments.js';
import {collectDailyData,validateDailyData,type DailyData} from './momentum-100-data.js';
import {benchmark,replayDaily,type DailyCost,type Mode} from './momentum-100-replay.js';
import {diagnoseReversal} from './momentum-100-reversal.js';
import {screenMomentum} from './momentum-100-screen.js';
const [mode,sourceDir,outDir,...extra]=process.argv.slice(2);
if(!['--collect','--replay'].includes(mode??'')||!sourceDir||!outDir||resolve(sourceDir)===resolve(outDir)||extra.length)throw Error('Usage: momentum-100-cli <--collect|--replay> <development-source> <new-report>');
const raw=await readFile(new URL('../examples/momentum-100.plan.json',import.meta.url)),hash=createHash('sha256').update(raw).digest('hex');
if(hash!=='ae6875062414c2684a88a4f9259ea5c85d133a7dff8ef336d2f4a090eeb7fd90')throw Error('Frozen momentum protocol changed');
const plan=JSON.parse(raw.toString()),path=join(sourceDir,'development-daily.json');
await mkdir(outDir);let data:DailyData;
try{data=JSON.parse(await readFile(path,'utf8'));}
catch(e){if(mode!=='--collect'||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;await mkdir(sourceDir,{recursive:true});data=await collectDailyData(plan.development,plan.universe);await writeFile(path,JSON.stringify(data)+'\n',{flag:'wx'});}
validateDailyData(data,plan.development,plan.universe);
const costs=plan.costs as DailyCost[];
const benchmarks=costs.map(c=>({scenario:c.name,cash:benchmark(data,c,0),btc15:benchmark(data,c,15),btc100:benchmark(data,c,100)}));
const studies=(['temporal','rotation'] as Mode[]).map(name=>{
 const runs=costs.map(c=>replayDaily(data,plan.capital,c,name));
 return {name,screen:screenMomentum(runs,benchmarks.map(b=>b.btc15)),runs};
});
const diagnostic=costs.map(c=>diagnoseReversal(data,c));
const report={protocol:plan.protocol,planSha256:hash,sourceSha256:semanticHash(data),window:plan.development,universe:plan.universe,coverage:data.instruments.map(d=>({symbol:d.symbol,days:d.days.length,rules:d.rules})),benchmarks,
 studies:studies.map(s=>({...s,runs:s.runs.map(({orders,trades,marks,...metrics})=>metrics)})),
 reversalDiagnostic:{runs:diagnostic.map(({events,...metrics})=>metrics),positiveDiagnostic:diagnostic.every(d=>d.positiveDiagnostic),eligibleForIndependentTradingValidation:false},
 developmentCandidates:studies.filter(s=>s.screen.passed).map(s=>s.name),
 independentDataCollected:false,realMoneyApproved:false,demoIntegrationApproved:false,ordersSent:0,paidAiCalls:false,
 limitations:['Presently chosen fixed universe, survivor bias; instrument rules as collected, not historical.','Taker costs modeled, 7 additional account fee rates unconfirmed; no executable order book or native fill evidence.','Daily open is fill proxy, stop-first with gaps; drawdown from end-of-day marked liquidation, not intraday.','No forced end close; closed trades and marked equity reported independently.','Reversal events overlap across assets, gross dependency not a portfolio or independent evidence; diagnostic excludes quantity constraints, not tradable returns.','Costs exclude hosting and taxes; break-even is mathematical average only.']};
await writeFile(join(outDir,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
await writeFile(join(outDir,'ledgers.json'),JSON.stringify({studies,diagnostic},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({sourceSha256:report.sourceSha256,studies:report.studies.map(s=>({name:s.name,screen:s.screen,runs:s.runs.map(r=>({scenario:r.scenario,closedTrades:r.closedTrades,netReturnUsdt:r.netReturnUsdt,profitFactor:r.profitFactor,maxDrawdownPercent:r.maxDrawdownPercent}))})),diagnostic:report.reversalDiagnostic,developmentCandidates:report.developmentCandidates,ordersSent:0}));
