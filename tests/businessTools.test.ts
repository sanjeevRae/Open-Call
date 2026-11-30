import { test } from "node:test";
import assert from "node:assert/strict";
import { KnowledgeBase, type KnowledgeBaseData } from "../src/kb/knowledgeBase";
import { CustomerStore } from "../src/memory/customerStore";
import { dispatchBusinessTool, listBusinessTools, type BusinessToolContext } from "../src/tools/businessTools";

const PHONE = "+9779812345621";

function makeCtx(): BusinessToolContext {
  const data: KnowledgeBaseData = {
    businessName: "Chitra Tech",
    entries: [
      {
        id: "chitratap",
        topic: "ChitraTap product",
        keywords: ["chitratap", "nfc", "stand"],
        answer: "ChitraTap is our NFC and QR smart digital business stand.",
        // Commercial facts live on the entry when the owner provides them.
        ...({ price: 4500, currency: "NPR", stock: 12 } as object),
      },
      {
        id: "services",
        topic: "services offered",
        keywords: ["services", "website", "app"],
        answer: "We build websites and mobile apps.",
      },
    ],
  };
  return { kb: new KnowledgeBase(data), customers: new CustomerStore(":memory:"), now: () => new Date("2026-11-30T08:00:00.000Z") };
}

test("registry lists the four diagram business tools", () => {
  assert.deepEqual(listBusinessTools().sort(), ["check_customer", "create_lead", "lookup_product", "schedule_callback"]);
});

test("lookup_product: found, with price/stock only because the KB carries them", async () => {
  const res = await dispatchBusinessTool("lookup_product", { query: "tell me about ChitraTap" }, makeCtx());
  assert.equal(res.ok, true);
  const result = res.result as any;
  assert.equal(result.found, true);
  assert.equal(result.price, 4500);
  assert.equal(result.currency, "NPR");
  assert.equal(result.stock, 12);
});

test("lookup_product: KB entry without commercial facts -> price/stock are null, never invented", async () => {
  const res = await dispatchBusinessTool("lookup_product", { query: "what services do you offer" }, makeCtx());
  assert.equal(res.ok, true);
  const result = res.result as any;
  assert.equal(result.found, true);
  assert.equal(result.price, null);
  assert.equal(result.stock, null);
});

test("lookup_product: not in the KB -> found:false", async () => {
  const res = await dispatchBusinessTool("lookup_product", { query: "do you sell motorcycles in Pokhara" }, makeCtx());
  assert.equal(res.ok, true);
  const result = res.result as any;
  assert.equal(result.found, false);
  assert.equal(result.price, null);
  assert.equal(result.stock, null);
});

test("schedule_callback stores a follow-up on the customer profile", async () => {
  const ctx = makeCtx();
  const res = await dispatchBusinessTool(
    "schedule_callback",
    { phone: PHONE, whenIso: "2026-12-01T10:00:00.000Z", note: "discuss website quote" },
    ctx,
  );
  assert.equal(res.ok, true);
  assert.equal((res.result as any).scheduled, true);
  const profile = ctx.customers.identify(PHONE);
  assert.equal(profile?.followUps.length, 1);
  assert.match(profile?.followUps[0] ?? "", /callback @ 2026-12-01T10:00:00\.000Z: discuss website quote/);
});

test("schedule_callback rejects a non-ISO time", async () => {
  const res = await dispatchBusinessTool("schedule_callback", { phone: PHONE, whenIso: "next Tuesday-ish" }, makeCtx());
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /not a valid ISO/);
});

test("create_lead upserts the profile and records the lead", async () => {
  const ctx = makeCtx();
  const res = await dispatchBusinessTool("create_lead", { phone: PHONE, name: "Lead Person", interest: "ecommerce website" }, ctx);
  assert.equal(res.ok, true);
  const profile = ctx.customers.identify(PHONE);
  assert.equal(profile?.name, "Lead Person");
  assert.deepEqual(profile?.preferences, ["lead interest: ecommerce website"]);
  assert.equal(profile?.callHistory.length, 1);
  assert.match(profile?.callHistory[0].outcome ?? "", /lead created/);
});

test("check_customer reports found + counts, and found:false for strangers", async () => {
  const ctx = makeCtx();
  await dispatchBusinessTool("create_lead", { phone: PHONE, interest: "apps" }, ctx);
  const found = await dispatchBusinessTool("check_customer", { phone: PHONE }, ctx);
  assert.equal(found.ok, true);
  assert.equal((found.result as any).found, true);
  assert.equal((found.result as any).calls, 1);

  const stranger = await dispatchBusinessTool("check_customer", { phone: "+9779000000000" }, ctx);
  assert.equal(stranger.ok, true);
  assert.equal((stranger.result as any).found, false);
});

test("unknown tool -> ok:false with an error, never a throw", async () => {
  const res = await dispatchBusinessTool("delete_everything", {}, makeCtx());
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /unknown tool/);
});

test("missing required argument -> ok:false", async () => {
  const res = await dispatchBusinessTool("lookup_product", {}, makeCtx());
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /query/);
});
