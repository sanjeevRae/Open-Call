/**
 * LatencyTracker — per-turn response latency for the voice agent.
 *
 * A "turn" is: customer finishes speaking (speech-end timestamp) ->
 * first AI audio is ready to play (first-audio timestamp).
 *
 * Hard requirement: first audible response <= 2000 ms.
 * Engineering budget: 1000–1750 ms (see docs/REQUIREMENTS.md).
 * 0 ms is physically impossible; this class exists so we measure the
 * real number instead of claiming it.
 */

export interface TurnRecord {
  speechEndAtMs: number;
  firstAudioAtMs: number;
  latencyMs: number;
}

export interface LatencyStats {
  count: number;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  /** Percentage of turns at or under the budget (default 2000 ms). */
  withinBudgetPct: number;
}

export const DEFAULT_BUDGET_MS = 2000;

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  // Nearest-rank method.
  const rank = Math.ceil((p / 100) * sortedAsc.length);
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, rank - 1));
  return sortedAsc[idx];
}

export class LatencyTracker {
  private readonly latenciesMs: number[] = [];
  private readonly budgetMs: number;
  private lastLatency: number | null = null;

  constructor(budgetMs: number = DEFAULT_BUDGET_MS) {
    this.budgetMs = budgetMs;
  }

  /** Record a turn from its two timestamps (same clock, e.g. Date.now()). */
  recordTurn(speechEndAtMs: number, firstAudioAtMs: number): TurnRecord {
    const latencyMs = Math.max(0, firstAudioAtMs - speechEndAtMs);
    this.latenciesMs.push(latencyMs);
    this.lastLatency = latencyMs;
    return { speechEndAtMs, firstAudioAtMs, latencyMs };
  }

  /** Record a directly measured latency (useful for synthetic harnesses). */
  recordLatency(latencyMs: number): void {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) {
      throw new Error(`Invalid latency value: ${latencyMs}`);
    }
    this.latenciesMs.push(latencyMs);
    this.lastLatency = latencyMs;
  }

  /** Most recent turn latency, or null when no turn has been recorded. */
  get lastLatencyMs(): number | null {
    return this.lastLatency;
  }

  /** Copy of every recorded latency, in turn order. */
  getLatencies(): number[] {
    return [...this.latenciesMs];
  }

  /** True when a single turn latency breaches the given threshold (default: the budget). */
  isBreach(latencyMs: number, thresholdMs: number = this.budgetMs): boolean {
    return latencyMs > thresholdMs;
  }

  /** How many recorded turns breached the threshold (default: the 2000 ms budget). */
  breachCount(thresholdMs: number = this.budgetMs): number {
    return this.latenciesMs.filter((v) => v > thresholdMs).length;
  }

  /** True when any recorded turn breached the threshold. */
  hasBreach(thresholdMs: number = this.budgetMs): boolean {
    return this.breachCount(thresholdMs) > 0;
  }

  getStats(): LatencyStats {
    const count = this.latenciesMs.length;
    if (count === 0) {
      return { count: 0, meanMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, withinBudgetPct: 0 };
    }
    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const within = sorted.filter((v) => v <= this.budgetMs).length;
    return {
      count,
      meanMs: sum / count,
      medianMs: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      maxMs: sorted[count - 1],
      withinBudgetPct: (within / count) * 100,
    };
  }

  /** True only when we have data and the p95 is within the given budget. */
  isWithinBudget(budgetMs: number = this.budgetMs): boolean {
    const stats = this.getStats();
    return stats.count > 0 && stats.p95Ms <= budgetMs;
  }

  reset(): void {
    this.latenciesMs.length = 0;
  }
}
