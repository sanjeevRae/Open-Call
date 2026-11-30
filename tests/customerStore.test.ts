import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CustomerStore } from "../src/memory/customerStore";

const PHONE = "+9779812345621";

test("identify returns null for an unknown caller", () => {
  const store = new CustomerStore(":memory:");
  assert.equal(store.identify(PHONE), null);
  assert.equal(store.isPersistent, false);
});

test("upsert + identify round-trip, preferences de-duplicated", () => {
  const store = new CustomerStore(":memory:");
  store.upsertProfile({ phone: PHONE, name: "Test Customer", preferences: ["prefers Nepali"] });
  store.upsertProfile({ phone: PHONE, preferences: ["prefers Nepali", "morning calls"] });
  const profile = store.identify(PHONE);
  assert.ok(profile);
  assert.equal(profile.name, "Test Customer");
  assert.deepEqual(profile.preferences, ["prefers Nepali", "morning calls"]);
});

test("call records, summaries and follow-ups accumulate", () => {
  const store = new CustomerStore(":memory:");
  store.addCallRecord(PHONE, { at: "2026-11-30T08:00:00.000Z", direction: "inbound", durationSec: 95, outcome: "answered" });
  store.addCallRecord(PHONE, { at: "2026-11-30T09:00:00.000Z", direction: "outbound", outcome: "callback" });
  store.addSummary(PHONE, "Asked about ChitraTap pricing; wants a callback.");
  store.addFollowUp(PHONE, "callback @ 2026-12-01T10:00:00.000Z");
  const profile = store.identify(PHONE);
  assert.ok(profile);
  assert.equal(profile.callHistory.length, 2);
  assert.equal(profile.callHistory[0].durationSec, 95);
  assert.deepEqual(profile.summaries, ["Asked about ChitraTap pricing; wants a callback."]);
  assert.equal(profile.followUps.length, 1);

  const counts = store.summaryCounts(PHONE);
  assert.equal(counts?.calls, 2);
  assert.equal(counts?.summaries, 1);
  assert.equal(counts?.followUps, 1);
  assert.equal(counts?.lastCallAt, "2026-11-30T09:00:00.000Z");
});

test("listProfiles returns every stored customer", () => {
  const store = new CustomerStore(":memory:");
  store.upsertProfile({ phone: PHONE });
  store.upsertProfile({ phone: "+9779800000000", name: "Second" });
  const list = store.listProfiles();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((p) => p.phone).sort(), ["+9779800000000", PHONE].sort());
});

test("identify returns a copy — mutating it does not corrupt the store", () => {
  const store = new CustomerStore(":memory:");
  store.upsertProfile({ phone: PHONE, preferences: ["a"] });
  const copy = store.identify(PHONE);
  copy?.preferences.push("injected");
  assert.deepEqual(store.identify(PHONE)?.preferences, ["a"]);
});

test("file-backed store persists across instances (atomic write)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencall-customers-"));
  const file = path.join(dir, "customers.json");
  try {
    const first = new CustomerStore(file);
    assert.equal(first.isPersistent, true);
    first.upsertProfile({ phone: PHONE, name: "Persisted" });
    first.addCallRecord(PHONE, { at: "2026-11-30T08:00:00.000Z", direction: "inbound", outcome: "answered" });
    first.addSummary(PHONE, "round-trip summary");
    // No leftover tmp files from the atomic write.
    assert.deepEqual(fs.readdirSync(dir), ["customers.json"]);

    const second = new CustomerStore(file);
    const profile = second.identify(PHONE);
    assert.ok(profile);
    assert.equal(profile.name, "Persisted");
    assert.equal(profile.callHistory.length, 1);
    assert.deepEqual(profile.summaries, ["round-trip summary"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
