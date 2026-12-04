/**
 * EngineSettings — admin-managed engine connection settings.
 *
 * The NepVoice service URL can be set two ways:
 *
 *   1. `.env` (NEPVOICE_URL) — the deployment default, read by
 *      loadConfig into config.nepvoiceUrl.
 *   2. The admin dashboard's "Connect NepVoice" flow — an admin
 *      pastes the service URL, the server probes it, and on success
 *      the URL is saved HERE. This file wins over `.env` until the
 *      admin disconnects, so the engine can be (re)pointed at a
 *      NepVoice service with no `.env` edit and no restart.
 *
 * Storage: one small JSON file (default ./data/engine-settings.json,
 * override with SETTINGS_PATH). The file is loaded lazily and
 * tolerantly — a missing or corrupt file means "no admin settings",
 * never a crash — and saved by writing a temp file + rename so a
 * crash mid-write cannot leave a half-written settings file.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { AppConfig } from "../config";

export interface EngineSettingsData {
  nepvoiceUrl: string | null;
  /** ISO timestamp of the last change, or null when never set. */
  updatedAt: string | null;
}

/** Where the effective NepVoice URL came from. */
export type NepvoiceUrlSource = "admin" | "env" | null;

export interface EffectiveNepvoiceUrl {
  url: string | null;
  source: NepvoiceUrlSource;
}

export class EngineSettings {
  private readonly filePath: string;
  /** Null = not loaded from disk yet. */
  private data: EngineSettingsData | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /** The settings file path this store persists to. */
  get path(): string {
    return this.filePath;
  }

  private load(): EngineSettingsData {
    if (this.data) return this.data;
    let parsed: Partial<EngineSettingsData> | null = null;
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const json = JSON.parse(raw) as unknown;
      if (json !== null && typeof json === "object") {
        parsed = json as Partial<EngineSettingsData>;
      }
    } catch {
      // Missing or corrupt file = empty settings. Never throw.
      parsed = null;
    }
    this.data = {
      nepvoiceUrl:
        typeof parsed?.nepvoiceUrl === "string" && parsed.nepvoiceUrl
          ? parsed.nepvoiceUrl
          : null,
      updatedAt: typeof parsed?.updatedAt === "string" ? parsed.updatedAt : null,
    };
    return this.data;
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  /** The admin-saved NepVoice URL, or null when none is set. */
  getNepvoiceUrl(): string | null {
    return this.load().nepvoiceUrl;
  }

  /** ISO timestamp of the last admin change, or null. */
  getUpdatedAt(): string | null {
    return this.load().updatedAt;
  }

  /** Save an admin NepVoice URL (already probed healthy by the caller). */
  setNepvoiceUrl(url: string): void {
    this.data = { nepvoiceUrl: url, updatedAt: new Date().toISOString() };
    this.save();
  }

  /** Remove the admin NepVoice URL (the `.env` value, if any, applies again). */
  clearNepvoiceUrl(): void {
    this.data = { nepvoiceUrl: null, updatedAt: new Date().toISOString() };
    this.save();
  }

  /**
   * The NepVoice URL a new call should use right now: the admin
   * setting when one exists, else the `.env` value from config.
   * `source` says which one won ('admin' | 'env' | null).
   */
  effectiveNepvoiceUrl(config: AppConfig): EffectiveNepvoiceUrl {
    const adminUrl = this.getNepvoiceUrl();
    if (adminUrl) return { url: adminUrl, source: "admin" };
    if (config.nepvoiceUrl) return { url: config.nepvoiceUrl, source: "env" };
    return { url: null, source: null };
  }
}
