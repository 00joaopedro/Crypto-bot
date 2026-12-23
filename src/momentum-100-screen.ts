import type {replayDaily,benchmark} from './momentum-100-replay.js';
type Run=Pick<ReturnType<typeof replayDaily>,'scenario'|'closedTrades'|'profitFactorKind'|'profitFactor'|'netReturnUsdt'|'realizedPnlUsdt'|'expectancyUsdt'|'blocks'|'maxDrawdownPercent'|'realizedPnlWithoutTop3Usdt'>;
export function screenMomentum(runs:Run[],references:ReturnType<typeof benchmark>[]){
 const checks=runs.map((r,i)=>({
  scenario:r.scenario,sample:r.closedTrades>=30,
  pf:r.profitFactorKind==='unbounded'||(r.profitFactorKind==='finite'&&r.profitFactor!==null&&r.profitFactor>(i===0?1.30:1)),
  net:r.netReturnUsdt>0&&r.realizedPnlUsdt>0&&r.expectancyUsdt!==null&&r.expectancyUsdt>0,
  blocks:r.blocks.length===3&&r.blocks.filter(b=>b.netReturnUsdt>0&&b.realizedPnlUsdt>0).length>=2,
  drawdown:r.maxDrawdownPercent<=10,
  withoutTop3:r.realizedPnlWithoutTop3Usdt>0,
  benchmark:references[i]?.allocationUsdt===15&&r.netReturnUsdt>Math.max(0,references[i]!.netReturnUsdt)
 }));
 return {checks,passed:checks.length===2&&checks[0]!.scenario==='standard'&&checks[1]!.scenario==='adverse'&&checks.every(c=>c.sample&&c.pf&&c.net&&c.blocks&&c.drawdown&&c.withoutTop3&&c.benchmark)};
}
