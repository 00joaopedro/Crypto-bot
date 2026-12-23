import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {semanticHash} from './cost-experiments.js';
import {DAY,validateDailyData,type DailyData} from './momentum-100-data.js';
import {benchmark,mean,type DailyCost} from './momentum-100-replay.js';
import {screenMomentum} from './momentum-100-screen.js';
import {replayRange} from './range-100-replay.js';
import type {Arm} from './range-100-signals.js';
import type {Expansion} from './adaptive-100-data.js';
const [sourcePath,reportPath,ledgerPath,outDir,...extra]=process.argv.slice(2);
if(!sourcePath||!reportPath||!ledgerPath||!outDir||extra.length)throw Error('Usage: range-100-cli <expanded-source> <adaptive-summary> <adaptive-ledger> <new-output-dir>');
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const raw=await readFile(new URL('../examples/range-100.plan.json',import.meta.url)),planHash=sha(raw);
if(planHash!=='b16cbd9d51b24cba2f5e240668305a6a84607a026ec4b826497229fdd0c78950')throw Error('Frozen complementary plan changed');
const plan=JSON.parse(raw.toString()),oldBytes=await readFile(new URL('../examples/momentum-100.plan.json',import.meta.url)),old=JSON.parse(oldBytes.toString());
if(sha(oldBytes)!==plan.capitalPlanSha256)throw Error('Prior capital rules changed');
const expansion:Expansion=JSON.parse(await readFile(sourcePath,'utf8')),reportBytes=await readFile(reportPath),ledgerBytes=await readFile(ledgerPath);
if(semanticHash(expansion)!==plan.sourceSha256||sha(reportBytes)!==plan.sourceReportSha256||sha(ledgerBytes)!=='3a5331af0101febba68d421b8a490efccbbd2cf60510ad2abc072900fd53d2de')throw Error('Frozen adaptive evidence changed');
const priorReport=JSON.parse(reportBytes.toString()),priorLedger=JSON.parse(ledgerBytes.toString()),data=expansion.data,universe=data.instruments.map(x=>x.symbol);
if(universe.length!==22||expansion.excluded.length!==0||priorReport.selected!==null)throw Error('Unexpected archived universe or decision');
validateDailyData(data,plan.development,universe);
const costs=old.costs as DailyCost[],arms=plan.arms as Arm[];
function pnlCorrelation(a:number[],b:number[]){
 if(a.length!==b.length||a.some(x=>!Number.isFinite(x))||b.some(x=>!Number.isFinite(x)))throw Error('Mismatched archived marks');
 const changes=(m:number[])=>m.map((x,i)=>x-(i?m[i-1]!:100)),x=changes(a),y=changes(b),mx=mean(x),my=mean(y),xx=x.reduce((s,v)=>s+(v-mx)**2,0),yy=y.reduce((s,v)=>s+(v-my)**2,0);
 return xx&&yy?x.reduce((s,v,i)=>s+(v-mx)*(y[i]!-my),0)/Math.sqrt(xx*yy):null;
}
const reset:DailyData={window:old.development,instruments:data.instruments.map(x=>({...x,days:x.days.slice((Date.parse(old.development.startUtc)-Date.parse(data.window.startUtc))/DAY)}))};
validateDailyData(reset,old.development,universe);
const evaluate=(name:string,d:DailyData)=>{
 const benchmarks=costs.map(c=>({scenario:c.name,cash:benchmark(d,c,0),btc15:benchmark(d,c,15)}));
 const prior=priorLedger.windows.find((w:{name:string})=>w.name===name)?.arms.find((a:{arm:{name:string}})=>a.arm.name==='adaptive-two');
 if(!prior)throw Error('Missing adaptive reference');
 return {name,window:d.window,days:d.instruments[0]!.days.length-d.window.warmupDays,benchmarks,arms:arms.map(arm=>{
  const runs=costs.map(c=>{
   const r=replayRange(d,old.capital,c,arm),ref=prior.runs.find((q:{scenario:string})=>q.scenario===c.name);
   if(!ref||r.maxConcurrent>2||r.maxEntryRiskRate>.01)throw Error('Risk or reference mismatch');
   return {...r,adaptiveDailyPnlCorrelation:pnlCorrelation(r.marks,ref.marks)};
  });
  return {arm,runs,screen:screenMomentum(runs,benchmarks.map(b=>b.btc15))};
 })};
};
const full=evaluate('extended',data),recent=evaluate('prior-reset',reset);
const decision=full.arms.map((a,i)=>({arm:a.arm,eligibleComplement:a.arm!=='range-control',extendedPass:a.screen.passed,priorResetPositive:recent.arms[i]!.runs.every(r=>r.netReturnUsdt>0&&r.realizedPnlUsdt>0),adverseWithoutTop3:a.runs[1]!.realizedPnlWithoutTop3Usdt}));
const selected=decision.filter(d=>d.eligibleComplement&&d.extendedPass&&d.priorResetPositive).sort((a,b)=>b.adverseWithoutTop3-a.adverseWithoutTop3)[0]?.arm??null;
const report={protocol:plan.protocol,planSha256:planHash,sourceSha256:plan.sourceSha256,priorAdaptiveSelected:priorReport.selected,universe,
 windows:[full,recent].map(w=>({...w,arms:w.arms.map(a=>({...a,runs:a.runs.map(({orders,trades,marks,...metrics})=>metrics)}))})),decision,selected,combinedPortfolioTested:false,independentDataCollected:false,demoIntegrationApproved:false,realMoneyApproved:false,ordersSent:0,paidAiCalls:false,
 limitations:['Development-only overlapping history; no new historical or independent data.','Current universe survivor bias, instrument precision proxies, fees for 19 pairs assumed.','Day open cross-sectional ranking and fill proxy, daily stop-first, gaps may exceed risk, not native fills.','Correlation descriptive only; overlapping cash days and small samples can obscure portfolio dependence.','Hosting and taxation excluded.']};
await mkdir(outDir);await writeFile(join(outDir,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});await writeFile(join(outDir,'ledgers.json'),JSON.stringify({windows:[full,recent]},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({decision,selected,arms:full.arms.map(a=>({arm:a.arm,screen:a.screen,runs:a.runs.map(r=>({scenario:r.scenario,signals:r.signals,closed:r.closedTrades,net:r.netReturnUsdt,pf:r.profitFactor,dd:r.maxDrawdownPercent,correlation:r.adaptiveDailyPnlCorrelation,withoutTop3:r.realizedPnlWithoutTop3Usdt,regimes:r.byRegime.map(q=>({regime:q.regime,net:q.netReturnUsdt,closed:q.closedTrades}))}))}))}));
