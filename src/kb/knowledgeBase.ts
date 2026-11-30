/**
 * Business knowledge base.
 *
 * Correct-information rule (hard requirement): the AI may only state
 * facts that come from this KB. A lookup that finds nothing returns
 * null, and the agent must then say it does not know and offer a
 * human hand-off — it must never invent a price, time, or fact.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface KbEntry {
  id: string;
  topic: string;
  keywords: string[];
  answer: string;
}

export interface KnowledgeBaseData {
  businessName: string;
  /** Spoken at call start before anything else (AI disclosure + consent). */
  disclosureLine?: string;
  entries: KbEntry[];
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

export class KnowledgeBase {
  readonly businessName: string;
  readonly disclosureLine: string;
  private readonly entries: KbEntry[];

  constructor(data: KnowledgeBaseData) {
    if (!data || !Array.isArray(data.entries)) {
      throw new Error("Invalid knowledge base: expected { businessName, entries[] }");
    }
    this.businessName = data.businessName ?? "";
    this.disclosureLine =
      data.disclosureLine ??
      "Hello, this is an AI assistant. This call may be recorded to help us serve you. Is it okay to continue?";
    this.entries = data.entries;
  }

  static fromFile(filePath: string): KnowledgeBase {
    const raw = fs.readFileSync(path.resolve(filePath), "utf8");
    return new KnowledgeBase(JSON.parse(raw) as KnowledgeBaseData);
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * Keyword/topic lookup. Returns the best-matching entry, or null
   * when nothing in the KB covers the query (caller must hand off,
   * not improvise).
   */
  lookup(query: string): KbEntry | null {
    const q = normalize(query);
    if (!q) return null;
    const qTokens = new Set(q.split(" "));

    let best: KbEntry | null = null;
    let bestScore = 0;

    for (const entry of this.entries) {
      let score = 0;
      const topic = normalize(entry.topic);
      // Whole topic phrase appearing in the query is the strongest signal.
      if (topic && q.includes(topic)) score += 10;

      for (const keyword of entry.keywords) {
        const kw = normalize(keyword);
        if (!kw) continue;
        if (kw.includes(" ")) {
          if (q.includes(kw)) score += 4;
        } else if (qTokens.has(kw)) {
          score += 2;
        }
      }
      // Topic word overlap as a weak fallback signal (stopwords excluded,
      // and on its own it can never reach the match threshold below).
      const stopwords = new Set(["the", "about", "and", "for", "our", "your"]);
      for (const word of topic.split(" ")) {
        if (word.length > 2 && !stopwords.has(word) && qTokens.has(word)) score += 1;
      }

      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
    }

    // Require a real signal (at least one keyword hit, a topic phrase,
    // or several topic words). A lone weak overlap is NOT a match —
    // returning an unrelated entry would make the AI answer wrongly.
    return bestScore >= 2 ? best : null;
  }
}
