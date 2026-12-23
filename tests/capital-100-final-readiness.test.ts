import { expect, it } from 'vitest';
import { assertNoGo, auditPositionDays, finalCapitalReadiness, ROTATION_NAMES } from '../src/capital-100-final-readiness.js';
const safe = {independentDataCollected:false, demoIntegrationApproved:false, realMoneyApproved:false, ordersSent:0, paidAiCalls:false};
const original = {...safe,developmentCandidates:[] as string[]};
const momentum = {...original,reversalDiagnostic:{positiveDiagnostic:false,eligibleForIndependentTradingValidation:false}};
const rotation = {...safe,originalControlReproduced:true,selected:null as string|null,decision:ROTATION_NAMES.map(name=>({name,extendedPass:false,recentPositive:true}))};
it('closes an all-rejected research round without a candidate',()=>{
  expect(()=>assertNoGo(original,momentum,rotation)).not.toThrow();
});
it('does not treat positive diagnostic or a candidate as authorization to use a holdout',()=>{
  expect(()=>assertNoGo({...original,developmentCandidates:['candidate']},momentum,rotation)).toThrow();
  expect(()=>assertNoGo(original,{...momentum,reversalDiagnostic:{...momentum.reversalDiagnostic,positiveDiagnostic:true}},rotation)).toThrow();
  expect(()=>assertNoGo(original,momentum,{...rotation,selected:'two-slots'})).toThrow();
  expect(()=>assertNoGo(original,momentum,{...rotation,decision:rotation.decision.map(d=>({...d,extendedPass:d.name==='two-slots'}))})).toThrow();
});
it('blocks unsafe or incomplete operational state and missing/duplicate decision rows',()=>{
  expect(()=>assertNoGo({...original,realMoneyApproved:true},momentum,rotation)).toThrow();
  expect(()=>assertNoGo(original,momentum,{...rotation,independentDataCollected:true})).toThrow();
  expect(()=>assertNoGo(original,momentum,{...rotation,decision:rotation.decision.slice(1)})).toThrow();
  expect(()=>assertNoGo(original,momentum,{...rotation,decision:rotation.decision.map(()=>rotation.decision[0]!)})).toThrow();
});
it('rejects substituted evidence before reading report content or emitting a decision',()=>{
  const forged=Buffer.from(JSON.stringify(original));
  expect(()=>finalCapitalReadiness({capital:forged,momentum:forged,rotation:forged,ledger:forged})).toThrow('Frozen development evidence mismatch: capital');
});
const D=86_400_000, start=Date.UTC(2024,0,1), end=start+4*D;
const a={symbol:'BTC/USDT',entryTimestamp:start,cost:4};
const b={symbol:'ETH/USDT',entryTimestamp:start+D,cost:2};
const c={symbol:'SOL/USDT',entryTimestamp:start+3*D,cost:3};
const input={start,end,slots:2,orders:[a,b,c],trades:[{...a,exitTimestamp:start+2*D},{...c,exitTimestamp:start+3*D}],openPositions:[b]};
it('counts close inventory correctly, including a same-day exit and a residual position',()=>{
  expect(auditPositionDays(input)).toEqual({days:4,closeDaysByPositionCount:[0,3,1],maxAtDailyClose:2,maxEntriesSameDay:1,medianEntryUsdt:3});
});
it('refuses oversubscribed or unmatched ledgers',()=>{
  expect(()=>auditPositionDays({...input,slots:1})).toThrow('limit exceeded');
  expect(()=>auditPositionDays({...input,openPositions:[]})).toThrow('Unmatched');
  expect(()=>auditPositionDays({...input,orders:[a,b,c,c]})).toThrow();
});
it('separates daily-close and same-day entries, refuses invalid date or duplicate outcomes',()=>{
  const x={...b,entryTimestamp:start};
  const result=auditPositionDays({...input,orders:[a,x,c],openPositions:[x]});
  expect(result.maxEntriesSameDay).toBe(2);
  expect(result.closeDaysByPositionCount).toEqual([0,2,2]);
  expect(()=>auditPositionDays({...input,trades:[...input.trades,input.trades[0]!]})).toThrow('duplicate');
  expect(()=>auditPositionDays({...input,orders:[{...a,entryTimestamp:start-1},b,c]})).toThrow();
});
