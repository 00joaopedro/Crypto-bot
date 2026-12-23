import { createHash } from 'node:crypto';
import type { replayRotation, Variant } from './rotation-100-replay.js';

// Published development evidence, not the reserved independent period. This final
// review cannot open a new study or promote a model. Changed evidence requires
// a new explicit review instead of an automatic retry with different results.
export const FROZEN_EVIDENCE = {
  capital: '8f3ab23bc048f1bb91a8774aa162d60232186b8df90965828d50979b10e1dfba',
  momentum: '445f80675ff6c0c04385e8dfea818f7f0c3f194233266b45cead8b0fd00614bb',
  rotation: '47c33add261d59d8a87a75ff915cf8c7579a35883cd2fe79206789832ff2dc36',
  ledger: 'f331c587d1b568ebd830845ff37196aec514ee28abc3faf99175aaa66eea36d6',
} as const;
type EvidenceName = keyof typeof FROZEN_EVIDENCE;
type SafeReport = {
  independentDataCollected: boolean;
  demoIntegrationApproved: boolean;
  realMoneyApproved: boolean;
  ordersSent: number;
  paidAiCalls: boolean;
};
type OriginalReport = SafeReport & { developmentCandidates: string[] };
type MomentumReport = OriginalReport & {
  reversalDiagnostic: { positiveDiagnostic: boolean; eligibleForIndependentTradingValidation: boolean };
};
type RotationReport = SafeReport & {
  originalControlReproduced: boolean;
  selected: string | null;
  decision: { name: string; extendedPass: boolean; recentPositive: boolean }[];
};
type RotationRun = ReturnType<typeof replayRotation>;
type RotationLedger = { windows: { name: string; window: { startUtc: string; endExclusiveUtc: string }; days: number; variants: { variant: Variant; runs: RotationRun[] }[] }[] };
export const ROTATION_NAMES = ['reference', 'frequency-3d', 'frequency-14d', 'two-slots', 'mixed-20-60', 'btc-regime', 'vol-budget-075'] as const;

function readFrozen<T>(name: EvidenceName, bytes: Buffer): T {
  if (createHash('sha256').update(bytes).digest('hex') !== FROZEN_EVIDENCE[name]) {
    throw new Error('Frozen development evidence mismatch: ' + name);
  }
  return JSON.parse(bytes.toString('utf8')) as T;
}

export function assertNoGo(capital: OriginalReport, momentum: MomentumReport, rotation: RotationReport) {
  for (const report of [capital, momentum, rotation]) {
    if (report.independentDataCollected !== false || report.demoIntegrationApproved !== false ||
        report.realMoneyApproved !== false || report.ordersSent !== 0 || report.paidAiCalls !== false) {
      throw new Error('Unexpected operational or independent-validation state');
    }
  }
  if (!Array.isArray(capital.developmentCandidates) || capital.developmentCandidates.length !== 0 ||
      !Array.isArray(momentum.developmentCandidates) || momentum.developmentCandidates.length !== 0 ||
      momentum.reversalDiagnostic?.positiveDiagnostic !== false ||
      momentum.reversalDiagnostic?.eligibleForIndependentTradingValidation !== false ||
      rotation.originalControlReproduced !== true || rotation.selected !== null ||
      !Array.isArray(rotation.decision) ||
      rotation.decision.length !== ROTATION_NAMES.length ||
      !rotation.decision.every((d, i) => d.name === ROTATION_NAMES[i] && d.extendedPass === false)) {
    throw new Error('Cannot close this frozen NO-GO review; separate candidate review required');
  }
}
const DAY = 86_400_000;
type Position = { symbol: string; entryTimestamp: number };
type Entry = Position & { cost: number };
type Exit = Position & { exitTimestamp: number };
const key = (p: Position) => p.symbol + ':' + p.entryTimestamp;
export function auditPositionDays(input: {
  start: number; end: number; slots: number;
  orders: Entry[]; trades: Exit[]; openPositions: Position[];
}) {
  const { start, end, slots, orders, trades, openPositions } = input;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start % DAY || end % DAY ||
      start >= end || !Number.isSafeInteger(slots) || slots < 1 || slots > 2) throw Error('Invalid daily audit window/slots');
  const exits = new Map<string, number>();
  const validDate = (t: number) => Number.isSafeInteger(t) && t >= start && t < end && t % DAY === 0;
  for (const p of trades) {
    if (!validDate(p.entryTimestamp) || !validDate(p.exitTimestamp) || p.exitTimestamp < p.entryTimestamp ||
        exits.has(key(p))) throw Error('Invalid or duplicate exit');
    exits.set(key(p), p.exitTimestamp);
  }
  for (const p of openPositions) {
    if (!validDate(p.entryTimestamp) || exits.has(key(p))) throw Error('Invalid or duplicate open position');
    exits.set(key(p), end);
  }
  const positionsByDay = Array.from({length: (end-start)/DAY}, () => new Set<string>());
  const entriesByDay = new Map<number, number>();
  const costs: number[] = [];
  for (const order of orders) {
    const exit = exits.get(key(order));
    if (exit === undefined || !validDate(order.entryTimestamp) || !Number.isFinite(order.cost) || order.cost <= 0) {
      throw Error('Unmatched or invalid entry');
    }
    exits.delete(key(order));
    costs.push(order.cost);
    entriesByDay.set(order.entryTimestamp, (entriesByDay.get(order.entryTimestamp) ?? 0) + 1);
    // End-of-day inventory only: a same-day exit is not held at close.
    for (let t = order.entryTimestamp; t < exit; t += DAY) {
      const symbols = positionsByDay[(t-start)/DAY]!;
      if (symbols.has(order.symbol)) throw Error('Duplicate symbol inventory at close');
      symbols.add(order.symbol);
      if (symbols.size > slots) throw Error('Simultaneous position limit exceeded at close');
    }
  }
  if (exits.size || [...entriesByDay.values()].some(n => n > slots)) throw Error('Unmatched exit or daily entry limit exceeded');
  costs.sort((a,b) => a-b);
  const midpoint = Math.floor(costs.length/2);
  const medianEntryUsdt = costs.length === 0 ? null :
    costs.length % 2 ? costs[midpoint]! : (costs[midpoint-1]!+costs[midpoint]!)/2;
  const closeDaysByPositionCount = Array.from({length: slots+1}, (_, n) => positionsByDay.filter(s => s.size === n).length);
  return {
    days: positionsByDay.length,
    closeDaysByPositionCount,
    maxAtDailyClose: Math.max(...positionsByDay.map(s => s.size)),
    maxEntriesSameDay: Math.max(0, ...entriesByDay.values()),
    medianEntryUsdt,
  };
}

export function finalCapitalReadiness(bytes: Record<EvidenceName, Buffer>) {
  const capital = readFrozen<OriginalReport>('capital', bytes.capital);
  const momentum = readFrozen<MomentumReport>('momentum', bytes.momentum);
  const rotation = readFrozen<RotationReport>('rotation', bytes.rotation);
  const ledger = readFrozen<RotationLedger>('ledger', bytes.ledger);
  assertNoGo(capital, momentum, rotation);
  const extended = ledger.windows.find(w => w.name === 'extended');
  if (!extended || extended.days !== 1277 ||
      extended.window.startUtc !== '2022-01-01T00:00:00Z' ||
      extended.window.endExclusiveUtc !== '2025-07-01T00:00:00Z' ||
      extended.variants.length !== ROTATION_NAMES.length ||
      !extended.variants.every((v,i) => v.variant.name === ROTATION_NAMES[i])) throw Error('Unexpected archived coverage');
  const concurrency = extended.variants.map(({variant, runs}) => ({
    name: variant.name, configuredSlots: variant.slots,
    runs: runs.map(r => {
      if (r.maxConcurrent > variant.slots || r.maxEntryRiskRate > 0.01 ||
          r.orders.length !== r.ordersPlaced || r.trades.length !== r.closedTrades) throw Error('Archived position or entry-risk mismatch');
      const measured = auditPositionDays({
        start: Date.parse(extended.window.startUtc), end: Date.parse(extended.window.endExclusiveUtc),
        slots: variant.slots, orders: r.orders, trades: r.trades, openPositions: r.openPositions,
      });
      if (measured.maxAtDailyClose > r.maxConcurrent) throw Error('Daily close exceeds archived peak');
      return {
        scenario: r.scenario, orders: r.ordersPlaced, closedTrades: r.closedTrades,
        winRatePercent: r.winRatePercent, netReturnUsdt: r.netReturnUsdt, expectancyUsdt: r.expectancyUsdt,
        maxConcurrentDuringReplay: r.maxConcurrent, maxPlannedEntryRiskPercent: 100*r.maxEntryRiskRate,
        ...measured,
      };
    }),
  }));
  return {
    protocol: 'capital-100-execution-3-final-readiness-v1',
    evidenceSha256: FROZEN_EVIDENCE,
    status: 'NO_GO_NO_ELIGIBLE_DEVELOPMENT_CANDIDATE',
    independentValidationPerformed: false,
    independentValidationApproved: false,
    independentDataCollected: false,
    reservedWindow: { startUtc: '2025-07-01T00:00:00Z', endExclusiveUtc: '2026-01-01T00:00:00Z' },
    demoIntegrationApproved: false, realMoneyApproved: false, ordersSent: 0, paidAiCalls: false,
    rejected: { capital: true, temporal: true, rotation: rotation.decision, extremeReversal: true },
    concurrency,
    limitations: [
      'Final review of archived development evidence; no independent returns or new hypothesis tested.',
      'Daily-close inventory ignores same-day round trips; replay peak includes positions before intraday stops.',
      'Entry-time planned stop risk is not a bound on losses through gaps or simultaneous correlated stops.',
      'Model costs and daily fills, not certified native OKX execution; infrastructure and tax excluded.',
    ],
  };
}
