import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {semanticHash} from './cost-experiments.js';
import {scanSwingV2,type SwingData} from './swing-v2-signals.js';
import {scanBreakoutV2} from './breakout-v2-signals.js';
import {scanDailyContinuation} from './daily-continuation-signals.js';
import {replaySwingV2,validateSwingMicro} from './swing-v2-replay.js';
import {replayBreakoutV2} from './breakout-v2-replay.js';
import {collectSwingMinuteWindows} from './swing-v2-data.js';
import {capitalScreen} from './capital-100-screen.js';
import type {MakerMicro} from './maker-pullback.js';
import type {ResearchCapital} from './research-capital.js';
const [mode,sourceDir,cacheDir,outDir,...extra]=process.argv.slice(2);
if(!['--collect','--replay'].includes(mode??'')||!sourceDir||!cacheDir||!outDir||extra.length||new Set([sourceDir,cacheDir,outDir].map(p=>resolve(p))).size!==3)throw Error('Usage: node dist/capital-100-cli.js <--collect|--replay> <frozen-source-directory> <separate-event-cache> <new-output-directory>');
const immutableRoot=new URL('../',import.meta.url),json=async(p:string|URL)=>JSON.parse(await readFile(p,'utf8'));
const raw=await readFile(new URL('examples/capital-100.plan.json',immutableRoot));
const hash=createHash('sha256').update(raw).digest('hex');
if(hash!=='538a7fb70143b901bc060d53748d2a4472deb163dd53840fa8e9642ae4e24ac1')throw Error('Frozen capital protocol changed');
const plan=JSON.parse(raw.toString()),window=plan.window;
const swing=await json(new URL('examples/swing-v2.plan.json',immutableRoot)),breakout=await json(new URL('examples/breakout-v2.plan.json',immutableRoot));
if(!isDeepStrictEqual(swing.riskLimits,plan.riskLimits)||!isDeepStrictEqual(breakout.riskLimits,plan.riskLimits)||!isDeepStrictEqual(swing.scenarios,breakout.scenarios))throw Error('Capital controls require identical prior risk limits and costs');
const data:SwingData=await json(join(sourceDir,'development-hours.json')),swingMicro:MakerMicro=await json(join(sourceDir,'swing-minutes.json')),breakoutMicro:MakerMicro=await json(join(sourceDir,'breakout-minutes.json'));
if(semanticHash(data)!==plan.source.hoursSha256||semanticHash(swingMicro)!==plan.source.swingMinutesSha256||semanticHash(breakoutMicro)!==plan.source.breakoutMinutesSha256)throw Error('Original source hash mismatch');
validateSwingMicro(data,swingMicro);validateSwingMicro(data,breakoutMicro);
await mkdir(outDir);if(mode==='--collect')await mkdir(cacheDir,{recursive:true});
const key=(w:{symbol:string;hour:number})=>w.symbol+':'+w.hour;
const combined=new Map<string,MakerMicro['windows'][number]>();
for(const w of [...swingMicro.windows,...breakoutMicro.windows]){
  const prior=combined.get(key(w));if(prior&&!isDeepStrictEqual(prior,w))throw Error('Original minute sources conflict');
  combined.set(key(w),w);
}
const originalKeys=new Set(combined.keys()), cacheFile=join(cacheDir,'extra-minutes.json');
let added:MakerMicro={windows:[],missing:[],publicRulesMatched:true};
try{added=await json(cacheFile);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
const verifyAdded=()=>{
  validateSwingMicro(data,added);
  const all=[...added.windows,...added.missing];
  if(all.length>plan.minuteBudgetNewWindows||new Set(all.map(key)).size!==all.length||all.some(w=>originalKeys.has(key(w))))throw Error('Separate minute cache violates source/budget');
};
verifyAdded();
const merged=():MakerMicro=>({windows:[...combined.values(),...added.windows],missing:added.missing,publicRulesMatched:swingMicro.publicRulesMatched&&breakoutMicro.publicRulesMatched&&added.publicRulesMatched});
const jobs=[
 {name:'swing-v2',protocol:swing,scan:scanSwingV2,replay:replaySwingV2,original:swingMicro,arms:plan.capitalArms as ResearchCapital[]},
 {name:'breakout-v2',protocol:breakout,scan:scanBreakoutV2,replay:replayBreakoutV2,original:breakoutMicro,arms:plan.capitalArms as ResearchCapital[]},
 {name:'daily-continuation',protocol:breakout,scan:scanDailyContinuation,replay:replayBreakoutV2,original:null,arms:[{bankUsdt:plan.dailyContinuation.bankUsdt,lotCeilingUsdt:plan.dailyContinuation.lotCeilingUsdt}] as ResearchCapital[]}
];
const studies=jobs.map(j=>({...j,...j.scan(data,j.protocol,window)}));
for(const j of studies.filter(j=>j.original)){
  const archived=await json(new URL('docs/'+j.name+'-results.json',immutableRoot)),ledger=await json(new URL('docs/'+j.name+'-ledgers.json',immutableRoot));
  for(let i=0;i<j.protocol.scenarios.length;i++){
    const r=j.replay(data,j.signals,j.original!,j.protocol,j.protocol.scenarios[i],window);
    if(!("orders" in r))throw Error("Frozen control has incomplete evidence");
    const {orders,events,closedTradeLedger,...metrics}=r;
    if(!isDeepStrictEqual(metrics,archived.phases[0].runs[i])||!isDeepStrictEqual({scenario:r.scenario,orders,events,closedTradeLedger},ledger.phases[0].runs[i]))throw Error('Frozen 17 USDT control drift: '+j.name);
  }
}
const runAll=()=>studies.map(j=>({name:j.name,signalCount:j.signals.length,funnel:j.funnel,arms:j.arms.map(capital=>{
  const runs=j.protocol.scenarios.map((s:any)=>j.replay(data,j.signals,merged(),j.protocol,s,window,capital));
  return {capital,runs,screen:capitalScreen(runs)};
})}));
// First batch: known entry windows for the separately frozen daily candidate. Remaining event hours are requested by replay.
const requestsForDaily=studies.filter(j=>!j.original).flatMap(j=>j.signals.flatMap(s=>[0,1,2,3].map(k=>({symbol:s.symbol,entryHour:s.entryHour+k*3600000}))));
const attempted=()=>new Set([...originalKeys,...added.windows.map(key),...added.missing.map(key)]);
const collect=async(requests:{symbol:string;entryHour:number}[])=>{
  const seen=attempted(),unique=new Map<string,{symbol:string;entryHour:number}>();
  for(const r of requests){const k=r.symbol+':'+r.entryHour;if(!seen.has(k))unique.set(k,r);}
  const available=plan.minuteBudgetNewWindows-added.windows.length-added.missing.length;
  const next=[...unique.values()].sort((a,b)=>a.entryHour-b.entryHour||a.symbol.localeCompare(b.symbol)).slice(0,available);
  if(mode!=='--collect'||!next.length)return false;
  const result=await collectSwingMinuteWindows(next,breakout.rules);
  added={windows:[...added.windows,...result.windows],missing:[...added.missing,...result.missing],publicRulesMatched:added.publicRulesMatched&&result.publicRulesMatched};verifyAdded();
  await writeFile(cacheFile+'.tmp',JSON.stringify(added)+'\n');await rename(cacheFile+'.tmp',cacheFile);
  console.log(JSON.stringify({extraWindows:added.windows.length,missing:added.missing.length}));
  return true;
};
await collect(requestsForDaily);
let results=runAll();
for(let iteration=0;iteration<plan.minuteBudgetNewWindows;iteration++){
  const needed=results.flatMap(j=>j.arms.flatMap(a=>a.runs.flatMap((r:any)=>r.needed??[])));
  if(!needed.length||!await collect(needed))break;
  results=runAll();
}
const summary={protocol:plan.protocol,planSha256:hash,source:plan.source,window,baselineReproduced:true,extraMinuteSha256:semanticHash(added),extraMinuteCoverage:{complete:added.windows.length,missing:added.missing.length},
  studies:results.map(j=>({...j,arms:j.arms.map(a=>({...a,runs:a.runs.map((r:any)=>{const {orders,events,closedTradeLedger,...metrics}=r;return {...metrics,returnPercent:Number.isFinite(r.netReturnUsdt)?100*r.netReturnUsdt/a.capital.bankUsdt:null};})}))})),
  developmentCandidates:results.flatMap(j=>j.arms.filter(a=>a.capital.bankUsdt===100&&a.screen.passed).map(a=>({hypothesis:j.name,capital:a.capital}))),
  independentDataCollected:false,demoIntegrationApproved:false,realMoneyApproved:false,ordersSent:0,paidAiCalls:false,
  limitations:['Known development history only; no independent or forward validation.','Original percentage sizing, one shared slot; absolute ceiling is controlled separately. No demonstrated fee reduction.','Historical maker fills and protection are modeled, not verified native fills. Costs exclude infrastructure and taxes.','Missing event data blocks replay and is never substituted by hourly assumptions.']};
await writeFile(join(outDir,'summary.json'),JSON.stringify(summary,null,2)+'\n');
await writeFile(join(outDir,'ledgers.json'),JSON.stringify(results,null,2)+'\n');
console.log(JSON.stringify(summary));
