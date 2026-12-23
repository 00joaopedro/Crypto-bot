// Development gate only; passing never authorizes an exchange order.
export function capitalScreen(runs: any[]) {
  const checks = runs.map((r,i)=>{
    const standard=i===0;
    return {scenario:r.scenario,
      complete:r.status==='modeled_replay_complete',
      sample:r.closedTrades>=30,
      pf:r.profitFactorKind==='unbounded'||(r.profitFactorKind==='finite'&&Number.isFinite(r.profitFactor)&&(standard?r.profitFactor>1.30:r.profitFactor>=1)),
      net:Number.isFinite(r.netReturnUsdt)&&Number.isFinite(r.realizedPnlUsdt)&&(standard?r.netReturnUsdt>0&&r.realizedPnlUsdt>0:r.netReturnUsdt>=0&&r.realizedPnlUsdt>=0),
      ev:Number.isFinite(r.expectancyUsdt)&&(standard?r.expectancyUsdt>0:r.expectancyUsdt>=0),
      blocks:Array.isArray(r.blocks)&&r.blocks.length===3&&r.blocks.every((b:any)=>b.complete)&&r.blocks.filter((b:any)=>b.netReturnUsdt>0&&b.realizedPnlUsdt>0).length>=2,
      drawdown:Number.isFinite(r.maxDrawdownPercent)&&r.maxDrawdownPercent>=0&&r.maxDrawdownPercent<=8,
      withoutTop3:r.realizedPnlWithoutTop3Usdt>0};
  });
  return {checks,passed:checks.length===2&&checks[0]!.scenario==='maker-target-standard'&&checks[1]!.scenario==='maker-target-adverse'&&checks.every(c=>c.complete&&c.sample&&c.pf&&c.net&&c.ev&&c.blocks&&c.drawdown&&c.withoutTop3)};
}
