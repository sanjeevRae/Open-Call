/**
 * CustomerStore — the "Customer Memory and Data" block from the
 * owner's architecture diagram: customer profiles, preferences /
 * interests / follow-ups, conversation summaries, and call history,
 * keyed by phone number. `identify(phone)` is the Caller
 * Identification step the orchestrator runs when a call starts.
 *
 * Storage: a single JSON file, written atomically (tmp + rename) so
 * a crash mid-write can never corrupt the store. Pass ':memory:' as
 * the path for an in-memory store (tests, ephemeral runs) — nothing
 * touches disk then.
 *
 * Privacy: profiles hold personal data. This store never logs phone
 * numbers in clear text — log lines go through maskPhone() from
 * src/log.ts (see docs/SECURITY.md for the retention rules the owner
 * must apply to the real file).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { logger, maskPhone } from "../log";

export interface CallRecord {
  /** ISO timestamp of the call. */
  at: string;
  direction: "inbound" | "outbound";
  durationSec?: number;
  outcome?: string;
}

export interface CustomerProfile {
  phone: string;
  name?: string;
  preferences: string[];
  followUps: string[];
  summaries: string[];
  callHistory: CallRecord[];
}

export interface CustomerSummaryCounts {
  phone: string;
  name?: string;
  calls: number;
  summaries: number;
  preferences: number;
  followUps: number;
  lastCallAt: string | null;
}

interface StoreFile {
  version: 1;
  profiles: CustomerProfile[];
}

function emptyProfile(phone: string): CustomerProfile {
  return { phone, preferences: [], followUps: [], summaries: [], callHistory: [] };
}

function clone(profile: CustomerProfile): CustomerProfile {
  return JSON.parse(JSON.stringify(profile)) as CustomerProfile;
}

export class CustomerStore {
  private readonly filePath: string | null;
  private readonly profiles = new Map<string, CustomerProfile>();

  constructor(storePath: string = ":memory:") {
    this.filePath = storePath === ":memory:" ? null : path.resolve(storePath);
    if (this.filePath && fs.existsSync(this.filePath)) {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as StoreFile;
      for (const profile of parsed.profiles ?? []) {
        // Defensive defaults for files written by older shapes.
        this.profiles.set(profile.phone, { ...emptyProfile(profile.phone), ...profile });
      }
    }
  }

  get isPersistent(): boolean {
    return this.filePath !== null;
  }

  /** Caller identification: the profile for a number, or null if unknown. */
  identify(phone: string): CustomerProfile | null {
    const profile = this.profiles.get(phone);
    return profile ? clone(profile) : null;
  }

  /** Create or merge a profile. Returns the stored profile (a copy). */
  upsertProfile(input: {
    phone: string;
    name?: string;
    preferences?: string[];
  }): CustomerProfile {
    const existing = this.profiles.get(input.phone) ?? emptyProfile(input.phone);
    if (input.name !== undefined) existing.name = input.name;
    for (const pref of input.preferences ?? []) {
      if (!existing.preferences.includes(pref)) existing.preferences.push(pref);
    }
    this.profiles.set(input.phone, existing);
    this.persist();
    logger.info("customer_upserted", { phone: maskPhone(input.phone) });
    return clone(existing);
  }

  /** Append a call record (creating the profile when new). */
  addCallRecord(phone: string, record: CallRecord): CustomerProfile {
    const profile = this.ensure(phone);
    profile.callHistory.push(record);
    this.persist();
    return clone(profile);
  }

  /** Append a conversation summary (post-call, may be async-generated). */
  addSummary(phone: string, summary: string): CustomerProfile {
    const profile = this.ensure(phone);
    profile.summaries.push(summary);
    this.persist();
    return clone(profile);
  }

  addPreference(phone: string, preference: string): CustomerProfile {
    const profile = this.ensure(phone);
    if (!profile.preferences.includes(preference)) profile.preferences.push(preference);
    this.persist();
    return clone(profile);
  }

  /** Append a follow-up item (e.g. a scheduled callback from businessTools). */
  addFollowUp(phone: string, followUp: string): CustomerProfile {
    const profile = this.ensure(phone);
    profile.followUps.push(followUp);
    this.persist();
    logger.info("customer_followup_added", { phone: maskPhone(phone) });
    return clone(profile);
  }

  listProfiles(): CustomerProfile[] {
    return [...this.profiles.values()].map(clone);
  }

  /** Compact counts for dashboards / check_customer — no full text dump. */
  summaryCounts(phone: string): CustomerSummaryCounts | null {
    const profile = this.profiles.get(phone);
    if (!profile) return null;
    const last = profile.callHistory[profile.callHistory.length - 1];
    return {
      phone: profile.phone,
      name: profile.name,
      calls: profile.callHistory.length,
      summaries: profile.summaries.length,
      preferences: profile.preferences.length,
      followUps: profile.followUps.length,
      lastCallAt: last?.at ?? null,
    };
  }

  private ensure(phone: string): CustomerProfile {
    let profile = this.profiles.get(phone);
    if (!profile) {
      profile = emptyProfile(phone);
      this.profiles.set(phone, profile);
    }
    return profile;
  }

  /** Atomic persist: write a temp file in the same directory, then rename. */
  private persist(): void {
    if (!this.filePath) return;
    const data: StoreFile = { version: 1, profiles: [...this.profiles.values()] };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }
}
