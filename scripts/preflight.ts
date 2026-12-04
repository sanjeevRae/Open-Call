/**
 * Production preflight — checks the OWNER-supplied pieces are in
 * place before a live deploy. Prints PASS/FAIL per check and exits
 * non-zero on any FAIL.
 *
 * It never prints secret VALUES, only whether each required key is
 * set. Right now, on a machine with no .env, this FAILS honestly —
 * supplying .env is the owner's part (see docs/SETUP.md).
 *
 * Usage: npm run preflight [-- --env=/path/to/.env]
 */

import * as fs from "node:fs";
import * as path from "node:path";

const BASE_REQUIRED_KEYS = ["OPENLINE_API_KEY", "DEVICE_AUTH_SECRET"];

function envFilePath(): string {
  const hit = process.argv.find((a) => a.startsWith("--env="));
  if (hit) return hit.split("=").slice(1).join("=");
  if (process.env.OPEN_CALL_ENV_FILE) return process.env.OPEN_CALL_ENV_FILE;
  return path.resolve(process.cwd(), ".env");
}

function parseEnvFile(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
    if (m) out.set(m[1], m[2].trim());
  }
  return out;
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function main(): void {
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
  check("Node >= 22", nodeMajor >= 22, `found ${process.versions.node}`);

  const envPath = envFilePath();
  const envExists = fs.existsSync(envPath);
  check(".env present", envExists, envExists ? envPath : `missing at ${envPath} (owner must supply it)`);

  if (envExists) {
    const env = parseEnvFile(envPath);
    // Engine-aware (2026-12-04): the NepVoice engine needs
    // NEPVOICE_URL; GEMINI_API_KEY is required only for AI_ENGINE=gemini.
    const engine = (env.get("AI_ENGINE") ?? process.env.AI_ENGINE ?? "nepvoice").trim().toLowerCase();
    const requiredKeys = [
      ...BASE_REQUIRED_KEYS,
      engine === "gemini" ? "GEMINI_API_KEY" : "NEPVOICE_URL",
    ];
    for (const key of requiredKeys) {
      const value = env.get(key) ?? process.env[key] ?? "";
      check(`${key} set`, value.trim().length > 0, value.trim() ? "set (value not shown)" : "empty");
    }
  } else {
    for (const key of [...BASE_REQUIRED_KEYS, "NEPVOICE_URL"]) {
      check(`${key} set`, false, "no .env to read");
    }
  }

  const kbPath = path.resolve(process.cwd(), "kb/business.example.json");
  let kbOk = false;
  let kbDetail = "";
  try {
    const kb = JSON.parse(fs.readFileSync(kbPath, "utf8")) as { entries?: unknown[] };
    kbOk = Array.isArray(kb.entries) && kb.entries.length > 0;
    kbDetail = kbOk ? `${kb.entries!.length} entries` : "no entries";
  } catch (err) {
    kbDetail = err instanceof Error ? err.message : String(err);
  }
  check("Knowledge base parses", kbOk, kbDetail);

  const distEntry = path.resolve(process.cwd(), "dist/src/index.js");
  check("dist built", fs.existsSync(distEntry), fs.existsSync(distEntry) ? distEntry : "run: npm run build");

  console.log(failures === 0 ? "\nPREFLIGHT PASS" : `\nPREFLIGHT FAIL (${failures} check(s))`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
