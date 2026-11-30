/**
 * CallGuard — outbound-call safety gate.
 *
 * Every outbound call must pass check() before it is dialled and be
 * counted with record() after it is placed. Three independent limits:
 *
 * 1. Allowlist: exact numbers, plus optional prefix rules (e.g. a
 *    whole office range). Anything not listed is refused — fail closed.
 * 2. Daily cap: total outbound calls per UTC day (SIM cost / abuse).
 * 3. Rate: calls per minute, via the shared sliding-window RateLimiter.
 *
 * check() never consumes budget; record() does. That way a refused or
 * failed dial does not burn the daily cap.
 *
 * Persistence: pass persistPath to keep the daily counts in a JSON
 * file (loaded on construct, saved atomically on every record()).
 * Without it the counts are in-memory only and a process restart
 * resets the daily cap — the ChatGPT round-2 review flagged exactly
 * that, and it is right: a safety cap that a restart defeats is not
 * a cap. The per-minute rate limiter stays in-memory by design (a
 * restart pausing outbound calls for a minute is fail-safe).
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { RateLimiter } from "./auth";

export type CallGuardReason = "not-allowlisted" | "daily-cap" | "rate";

export type CallGuardResult =
  | { allowed: true }
  | { allowed: false; reason: CallGuardReason };

export interface CallGuardOptions {
  /** Exact destination numbers that may be called. */
  allowlist: string[];
  /** Optional prefix rules: a destination starting with any of these is allowed. */
  prefixes?: string[];
  /** Max outbound calls per UTC day (total, all destinations). */
  dailyCap: number;
  /** Max outbound calls per minute (total). Default 5. */
  callsPerMinute?: number;
  /** Injectable clock for tests. Default Date.now. */
  now?: () => number;
  /** Optional JSON file path for durable daily counts. Omit for in-memory only. */
  persistPath?: string;
}

function normalize(number: string): string {
  return number.replace(/[\s-]/g, "");
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10); // YYYY-MM-DD, UTC
}

export class CallGuard {
  private readonly allowlist: Set<string>;
  private readonly prefixes: string[];
  private readonly dailyCap: number;
  private readonly now: () => number;
  private readonly rateLimiter: RateLimiter;
  private readonly dailyCounts = new Map<string, number>();
  private readonly persistPath?: string;

  constructor(options: CallGuardOptions) {
    if (options.dailyCap <= 0) throw new Error("CallGuard dailyCap must be positive");
    this.allowlist = new Set(options.allowlist.map(normalize));
    this.prefixes = (options.prefixes ?? []).map(normalize);
    this.dailyCap = options.dailyCap;
    this.now = options.now ?? Date.now;
    this.rateLimiter = new RateLimiter(options.callsPerMinute ?? 5, 60_000);
    this.persistPath = options.persistPath;
    if (this.persistPath) this.loadCounts();
  }

  private loadCounts(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.persistPath!, "utf8")) as Record<string, unknown>;
      for (const [day, count] of Object.entries(parsed)) {
        if (typeof count === "number" && count > 0) this.dailyCounts.set(day, count);
      }
    } catch {
      /* missing or corrupt file = start from zero, never crash the guard */
    }
  }

  private saveCounts(): void {
    if (!this.persistPath) return;
    const tmp = `${this.persistPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.dailyCounts)));
    renameSync(tmp, this.persistPath);
  }

  private isAllowlisted(to: string): boolean {
    const n = normalize(to);
    if (this.allowlist.has(n)) return true;
    return this.prefixes.some((p) => p.length > 0 && n.startsWith(p));
  }

  /** Calls already recorded today (UTC). */
  callsToday(nowMs: number = this.now()): number {
    return this.dailyCounts.get(utcDayKey(nowMs)) ?? 0;
  }

  check(to: string): CallGuardResult {
    if (!this.isAllowlisted(to)) return { allowed: false, reason: "not-allowlisted" };
    const nowMs = this.now();
    if (this.callsToday(nowMs) >= this.dailyCap) return { allowed: false, reason: "daily-cap" };
    if (this.rateLimiter.remaining("outbound", nowMs) <= 0) return { allowed: false, reason: "rate" };
    return { allowed: true };
  }

  /** Count one successfully placed outbound call against today's cap and the per-minute rate. */
  record(to: string): void {
    void to; // counts are totals per day, not per destination
    const nowMs = this.now();
    const key = utcDayKey(nowMs);
    this.dailyCounts.set(key, (this.dailyCounts.get(key) ?? 0) + 1);
    this.rateLimiter.allow("outbound", nowMs);
    this.saveCounts();
  }
}

/** Parse a comma-separated env value (CALL_ALLOWLIST) into a number list. */
export function parseAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
