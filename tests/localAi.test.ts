import { test } from "node:test";
import assert from "node:assert/strict";
import { UnavailableLocalAi, LocalAiUnavailableError, isLocalAiUnavailable } from "../src/ai/localAi";
import { ModelRouter } from "../src/ai/modelRouter";
import { loadConfig } from "../src/config";

test("disabled local AI reports unavailable and throws the typed error", async () => {
  const local = new UnavailableLocalAi();
  assert.equal(local.isAvailable(), false);
  await assert.rejects(() => local.transcribe(Buffer.alloc(320)), (err: unknown) => {
    assert.ok(err instanceof LocalAiUnavailableError);
    assert.equal((err as LocalAiUnavailableError).code, "LOCAL_AI_UNAVAILABLE");
    assert.ok(isLocalAiUnavailable(err));
    return true;
  });
  await assert.rejects(() => local.respond("hello"), LocalAiUnavailableError);
  await assert.rejects(() => local.synthesize("namaste"), LocalAiUnavailableError);
});

test("router treats disabled local AI as unavailable (config default off)", () => {
  const config = loadConfig({});
  assert.equal(config.localAiEnabled, false);
  assert.equal(config.kritiUrl, null);
  const router = new ModelRouter({ localAiEnabled: config.localAiEnabled });
  const local = router.getStatus().find((m) => m.id === "local");
  assert.equal(local?.available, false);
  assert.equal(local?.unavailableReason, "local AI not enabled");
  // With every cloud model failed, the router must NOT fall through
  // to the disabled local pipeline — it returns null (safe fallback).
  router.reportFailure("gemini-3.8-live", "5xx");
  router.reportFailure("gemini-3.1-flash-live-preview", "5xx");
  router.reportFailure("gemini-2.5-flash-native-audio-preview-12-2025", "5xx");
  assert.equal(router.selectModel(), null);
});

test("config parses LOCAL_AI_ENABLED and the model server URLs", () => {
  const config = loadConfig({
    LOCAL_AI_ENABLED: "true",
    KRITI_URL: "http://127.0.0.1:9001",
    QWEN_URL: "http://127.0.0.1:9002",
    SWAR_URL: "http://127.0.0.1:9003",
  });
  assert.equal(config.localAiEnabled, true);
  assert.equal(config.kritiUrl, "http://127.0.0.1:9001");
  assert.equal(config.qwenUrl, "http://127.0.0.1:9002");
  assert.equal(config.swarUrl, "http://127.0.0.1:9003");
});
