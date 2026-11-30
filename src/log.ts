/**
 * Structured JSON logger (no dependencies).
 *
 * One JSON object per line: { level, ts, event, callId?, latencyMs?, ... }
 * Designed for VPS log files / journald: greppable, parseable, and
 * PII-safe — phone numbers must go through maskPhone() before they
 * are ever put in a field (see maskPhone below and docs/SECURITY.md).
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "alert";

export interface LogFields {
  callId?: string;
  latencyMs?: number;
  [key: string]: unknown;
}

export type LogSink = (line: string) => void;

/** Mask a phone number, keeping only the last 3 digits: "9812345621" -> "*******621". */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "***";
  const digits = String(phone).replace(/\D/g, "");
  if (digits.length <= 3) return "***";
  return "*".repeat(digits.length - 3) + digits.slice(-3);
}

export class Logger {
  private readonly sink: LogSink;

  constructor(sink: LogSink = (line) => console.log(line)) {
    this.sink = sink;
  }

  log(level: LogLevel, event: string, fields: LogFields = {}): void {
    const record: Record<string, unknown> = {
      level,
      ts: new Date().toISOString(),
      event,
      ...fields,
    };
    this.sink(JSON.stringify(record));
  }

  debug(event: string, fields?: LogFields): void {
    this.log("debug", event, fields);
  }
  info(event: string, fields?: LogFields): void {
    this.log("info", event, fields);
  }
  warn(event: string, fields?: LogFields): void {
    this.log("warn", event, fields);
  }
  error(event: string, fields?: LogFields): void {
    this.log("error", event, fields);
  }
  /** Latency-budget breaches and other operator-worthy events. */
  alert(event: string, fields?: LogFields): void {
    this.log("alert", event, fields);
  }
}

export const logger = new Logger();
