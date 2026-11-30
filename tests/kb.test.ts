import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { KnowledgeBase } from "../src/kb/knowledgeBase";

const kbPath = path.join(__dirname, "..", "kb", "business.example.json");

test("loads the example KB and finds known topics", () => {
  const kb = KnowledgeBase.fromFile(kbPath);
  assert.ok(kb.size >= 5);
  assert.equal(kb.businessName, "Chitra Tech");

  const services = kb.lookup("what services do you offer?");
  assert.ok(services);
  assert.equal(services.id, "services");

  const location = kb.lookup("where is your office located?");
  assert.ok(location);
  assert.equal(location.id, "location");
});

test("unknown questions return null so the agent must hand off, not invent", () => {
  const kb = KnowledgeBase.fromFile(kbPath);
  assert.equal(kb.lookup("do you sell motorcycles?"), null);
  assert.equal(kb.lookup("what is the capital of France?"), null);
  assert.equal(kb.lookup(""), null);
});

test("the example KB deliberately contains no prices to invent", () => {
  const kb = KnowledgeBase.fromFile(kbPath);
  // A price question must not produce a fabricated price answer.
  const hit = kb.lookup("how much does a motorcycle cost?");
  assert.equal(hit, null);
});
