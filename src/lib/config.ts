// Server-only configuration. Never import from a client component.
import "server-only";

// The only trading origin this code will ever call. Not configurable on purpose.
export const ALPACA_TRADING_ORIGIN = "https://paper-api.alpaca.markets";
export const ALPACA_DATA_ORIGIN = "https://data.alpaca.markets";

// Immutable assignment ceiling. Emailed changes may only tighten within these.
export const ASSIGNMENT = {
  maxCap: 0.1,
  maxHoldSessions: 3,
  pilotStart: "2026-12-14",
  pilotEnd: "2026-12-18",
  startingEquity: 100000,
  authorizedSender: "squad_1@pg27.mesaschool.co",
  senderDomain: "pg27.mesaschool.co",
} as const;

export type AppEnv = "production" | "preview" | "replay" | "test";

export function appEnv(): AppEnv {
  const v = process.env.APP_ENV;
  if (v === "production" || v === "preview" || v === "replay" || v === "test") return v;
  return "test";
}

/** External writes (broker orders, real mail) are possible only in production. */
export function externalWritesAllowed(): boolean {
  return appEnv() === "production";
}

export function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new MissingConfig(name);
  return v;
}

export function has(name: string): boolean {
  return Boolean(process.env[name]);
}

export class MissingConfig extends Error {
  constructor(public variable: string) {
    super(`missing configuration: ${variable}`);
  }
}

export const settings = {
  geminiModel: () => process.env.GEMINI_MODEL || "gemini-3.5-flash",
  geminiDailyCallCap: () => Number(process.env.GEMINI_DAILY_CALL_CAP || 200),
  alertAddress: () => process.env.ALERT_ADDRESS || process.env.GMAIL_USER || "",
  secUserAgent: () => process.env.SEC_USER_AGENT || "",
  reportRecipient: () => process.env.REPORT_RECIPIENT || ASSIGNMENT.authorizedSender,
  promptVersion: "research-v2", // v2: scalar prior/new values and field limits in the prompt
  parserVersion: "policy-parser-v1",
};
