/**
 * Business Tools — the diagram's "Business Tools" block, exposed to
 * the AI as Gemini function calls:
 *
 *   lookup_product(query)        -> product / price / stock facts
 *   schedule_callback({...})     -> callback / appointment scheduler
 *   create_lead({...})           -> CRM / leads / orders (lead intake)
 *   check_customer(phone)        -> caller identification + history
 *
 * Correct-information rule (same as the KB): product facts come ONLY
 * from the KnowledgeBase. Price/stock are returned only when the KB
 * entry actually carries them; otherwise they are null and the AI
 * must say so / hand off — never invent a price or a stock level.
 *
 * "CRM / leads / orders" here is lead intake on top of CustomerStore.
 * A real CRM/orders system stays an owner integration (see
 * docs/ARCHITECTURE.md mapping table).
 */

import type { KnowledgeBase, KbEntry } from "../kb/knowledgeBase";
import type { CustomerStore } from "../memory/customerStore";
import { maskPhone } from "../log";

/** KB entries may optionally carry commercial facts. */
export interface KbProductEntry extends KbEntry {
  price?: number | string;
  currency?: string;
  stock?: number;
}

export interface BusinessToolContext {
  kb: KnowledgeBase;
  customers: CustomerStore;
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: BusinessToolContext,
) => Promise<unknown> | unknown;

export interface ToolDispatchResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

function requireString(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`missing required string argument: ${field}`);
  }
  return value.trim();
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Product / price / stock lookup. `found:false` (with null price and
 * stock) means "not in the KB" — the AI must not improvise an answer.
 */
export const lookupProduct: ToolHandler = (args, ctx) => {
  const query = requireString(args, "query");
  const entry = ctx.kb.lookup(query) as KbProductEntry | null;
  if (!entry) {
    return { found: false, query, topic: null, answer: null, price: null, currency: null, stock: null };
  }
  return {
    found: true,
    query,
    topic: entry.topic,
    answer: entry.answer,
    // Only what the KB actually states. Absent in KB -> null, and the
    // AI must say the price/stock is not available rather than guess.
    price: entry.price ?? null,
    currency: entry.currency ?? null,
    stock: entry.stock ?? null,
  };
};

/** Schedule a callback: stored as a follow-up on the customer profile. */
export const scheduleCallback: ToolHandler = (args, ctx) => {
  const phone = requireString(args, "phone");
  const whenIso = requireString(args, "whenIso");
  if (Number.isNaN(Date.parse(whenIso))) {
    throw new Error(`whenIso is not a valid ISO date/time: ${whenIso}`);
  }
  const note = optionalString(args, "note");
  const followUp = note ? `callback @ ${whenIso}: ${note}` : `callback @ ${whenIso}`;
  ctx.customers.addFollowUp(phone, followUp);
  return { scheduled: true, phone, when: whenIso, note: note ?? null, followUp };
};

/** Lead intake: upsert the profile, record the interest + a lead record. */
export const createLead: ToolHandler = (args, ctx) => {
  const phone = requireString(args, "phone");
  const name = optionalString(args, "name");
  const interest = optionalString(args, "interest");
  const now = (ctx.now ?? (() => new Date()))();
  ctx.customers.upsertProfile({ phone, name, preferences: interest ? [`lead interest: ${interest}`] : [] });
  const profile = ctx.customers.addCallRecord(phone, {
    at: now.toISOString(),
    direction: "outbound",
    outcome: interest ? `lead created — ${interest}` : "lead created",
  });
  return { created: true, phone, name: profile.name ?? null, interest: interest ?? null };
};

/** Caller identification + compact history counts for the AI/operator. */
export const checkCustomer: ToolHandler = (args, ctx) => {
  const phone = requireString(args, "phone");
  const counts = ctx.customers.summaryCounts(phone);
  if (!counts) return { found: false, phone };
  return { found: true, ...counts };
};

/** Tool registry: Gemini function name -> handler. */
export const businessTools: Record<string, ToolHandler> = {
  lookup_product: lookupProduct,
  schedule_callback: scheduleCallback,
  create_lead: createLead,
  check_customer: checkCustomer,
};

export function listBusinessTools(): string[] {
  return Object.keys(businessTools);
}

/**
 * Dispatch a tool call by name. Never throws: unknown tools and bad
 * arguments come back as { ok:false, error } so the call can hand
 * off to a human instead of crashing.
 */
export async function dispatchBusinessTool(
  name: string,
  args: Record<string, unknown>,
  ctx: BusinessToolContext,
): Promise<ToolDispatchResult> {
  const handler = businessTools[name];
  if (!handler) {
    return { ok: false, error: `unknown tool: ${name}` };
  }
  try {
    const result = await handler(args ?? {}, ctx);
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Masked-phone helper re-exported for callers that log tool results. */
export { maskPhone };
