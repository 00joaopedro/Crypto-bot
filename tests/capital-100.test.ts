import {expect,it} from 'vitest';
import {validateResearchCapital} from '../src/research-capital.js';
import {capitalScreen} from '../src/capital-100-screen.js';
import {completeUtcDays,dailyContinuationChecks} from '../src/daily-continuation-signals.js';
it('rejects invalid bank and ceiling',()=>{
 for(const c of [{bankUsdt:NaN,lotCeilingUsdt:10},{bankUsdt:0,lotCeilingUsdt:10},{bankUsdt:100,lotCeilingUsdt:101},{bankUsdt:100,lotCeilingUsdt:0}])expect(()=>validateResearchCapital(c)).toThrow();
});
it('aggregates only complete UTC days, never partial days',()=>{
 const h=Array.from({length:52},(_,i)=>({timestamp:(i+22)*3600000,open:100,high:102+i,low:99,close:101,volume:1}));
 const d=completeUtcDays(h);expect(d).toHaveLength(2);expect(d[0]!.timestamp).toBe(86400000);expect(d[0]!.volume).toBe(24);
 expect(completeUtcDays(h.filter((_,i)=>i!==5))).toHaveLength(1);
});
it('uses only daily bars already closed at the four-hour decision and prior breakout levels',()=>{
 const days=Array.from({length:40},(_,i)=>({timestamp:i*86400000,open:100+i,high:102+i,low:99+i,close:101+i,volume:100}));
 const start=30*86400000-80*14400000;
 const four=Array.from({length:81},(_,i)=>({timestamp:start+i*14400000,open:140,high:142,low:139,close:141,volume:100}));
 Object.assign(four[80]!,{close:145,high:146,volume:150});
 const before=dailyContinuationChecks(four,days)!;
 expect(Object.values(before.checks).every(Boolean)).toBe(true);expect(before.top).toBe(142);
 for(const d of days.slice(30))d.close=1;
 expect(dailyContinuationChecks(four,days)).toEqual(before);
 four[80]!.high=999;expect(dailyContinuationChecks(four,days)!.top).toBe(142);
});
it('blocks tiny samples, cost collapse, high drawdown, and outlier dependency',()=>{
 const a={scenario:'maker-target-standard',status:'modeled_replay_complete',profitFactorKind:'finite',profitFactor:1.4,closedTrades:31,netReturnUsdt:2,realizedPnlUsdt:2,expectancyUsdt:.05,maxDrawdownPercent:2,realizedPnlWithoutTop3Usdt:1,blocks:[{complete:true,netReturnUsdt:1,realizedPnlUsdt:1},{complete:true,netReturnUsdt:1,realizedPnlUsdt:1},{complete:true,netReturnUsdt:0,realizedPnlUsdt:0}]};
 const b={...a,scenario:'maker-target-adverse'};
 expect(capitalScreen([a,b]).passed).toBe(true);
 for(const patch of [{closedTrades:29},{profitFactor:.99},{maxDrawdownPercent:8.01},{realizedPnlWithoutTop3Usdt:0},{expectancyUsdt:null},{status:'awaiting_minute_evidence'}])expect(capitalScreen([a,{...b,...patch}]).passed).toBe(false);
});
