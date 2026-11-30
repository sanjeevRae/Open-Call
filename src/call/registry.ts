/**
 * ActiveCallRegistry — in-memory list of calls currently in flight.
 *
 * Feeds the admin dashboard's "Live Calls" section. A CallOrchestrator
 * (or the /device connection handler) registers a call when it starts
 * and unregisters when it ends; state changes are pushed via
 * updateState(). Deliberately simple: one process, one Map, no
 * persistence — a server restart honestly means no live calls.
 */

import type { CallState } from "./orchestrator";

export interface ActiveCallInfo {
  callId: string;
  /** Caller/callee number as dialled (dashboard is auth-protected; logs must mask it). */
  phone?: string;
  state: CallState;
  /** Model pinned to this call by ModelRouter, when known. */
  modelId?: string;
  direction?: "inbound" | "outbound";
  /** Epoch ms when the call was registered. */
  startedAtMs: number;
}

export class ActiveCallRegistry {
  private readonly calls = new Map<string, ActiveCallInfo>();

  register(info: Omit<ActiveCallInfo, "startedAtMs"> & { startedAtMs?: number }): ActiveCallInfo {
    const record: ActiveCallInfo = { ...info, startedAtMs: info.startedAtMs ?? Date.now() };
    this.calls.set(record.callId, record);
    return record;
  }

  updateState(callId: string, state: CallState): void {
    const record = this.calls.get(callId);
    if (record) record.state = state;
  }

  updateModel(callId: string, modelId: string): void {
    const record = this.calls.get(callId);
    if (record) record.modelId = modelId;
  }

  unregister(callId: string): void {
    this.calls.delete(callId);
  }

  get(callId: string): ActiveCallInfo | null {
    return this.calls.get(callId) ?? null;
  }

  list(): ActiveCallInfo[] {
    return [...this.calls.values()].sort((a, b) => a.startedAtMs - b.startedAtMs);
  }

  get size(): number {
    return this.calls.size;
  }

  clear(): void {
    this.calls.clear();
  }
}

/** Shared instance used by src/index.ts (server + admin dashboard). */
export const sharedCallRegistry = new ActiveCallRegistry();
