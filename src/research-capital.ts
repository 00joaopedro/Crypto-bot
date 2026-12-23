// Research-only sizing. Defaults reproduce the frozen 17 USDT studies exactly.
export interface ResearchCapital {
  bankUsdt: number;
  lotCeilingUsdt: number;
}
export function validateResearchCapital(capital: ResearchCapital = { bankUsdt: 17, lotCeilingUsdt: 10 }): ResearchCapital {
  if (!Number.isFinite(capital.bankUsdt) || capital.bankUsdt <= 0 ||
      !Number.isFinite(capital.lotCeilingUsdt) || capital.lotCeilingUsdt <= 0 ||
      capital.lotCeilingUsdt > capital.bankUsdt) throw new Error('Invalid research capital');
  return capital;
}
