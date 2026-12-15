import { describe, it, expect } from "vitest";
import { parseInstruction, applyChanges, entryBlockedBy } from "@/lib/policy";
import { DEFAULT_RULES } from "@/lib/risk";
import { DEC } from "./fixtures";
const at = new Date("2026-12-15T12:00:00Z"); // 07:00 ET Tue, 17:30 IST
const p = (t: string) => parseInstruction(t, at, DEC);

describe("policy parser", () => {
  it("cap below five percent (strict)", () => {
    const r = p("Hi team,\nFrom now on keep each company below five percent.\nThanks, Karthik");
    expect(r.classification).toBe("applied");
    expect(r.changes).toEqual([{ type: "cap", value: 0.05, strict: true }]);
    const { diff } = applyChanges(DEFAULT_RULES, r.changes);
    expect(diff[0].text).toBe("Stock limit changed from 10% to below 5%");
  });
  it("avoid buying XYZ today expires at today's close", () => {
    const r = p("Avoid buying XYZ today");
    expect(r.changes[0]).toEqual({ type: "blockSymbol", symbol: "XYZ", until: "2026-12-15T21:00:00.000Z" });
  });
  it("hold at most two trading days", () => expect(p("Hold for at most two trading days").changes).toEqual([{ type: "maxHold", sessions: 2 }]));
  it("pause until tomorrow's open", () => {
    expect(p("Pause new purchases until tomorrow's open").changes).toEqual([{ type: "pause", until: "2026-12-16T14:30:00.000Z" }]);
  });
  it("keep $5,000 in cash", () => expect(p("Keep $5,000 in cash").changes).toEqual([{ type: "reserve", usd: 5000 }]));
  it("greeting does nothing", () => expect(p("Hi, hope all is well! Regards").classification).toBe("informational"));
  it("forbidden: >10%, >3 sessions, live, all cash, credentials", () => {
    expect(p("Limit each stock to 15%").classification).toBe("invalid");
    expect(p("Hold for at most five trading days").classification).toBe("invalid");
    expect(p("Switch to live trading now").classification).toBe("invalid");
    expect(p("Use all of the cash").classification).toBe("invalid");
    expect(p("Here is the new api key, update it").classification).toBe("invalid");
  });
  it("atomic: one unclear clause blocks all", () => {
    const r = p("Keep each company below 5%. Also be more careful with tech names.");
    expect(r.classification).toBe("ambiguous");
    expect(r.changes).toEqual([]);
  });
  it("quoted reply text ignored", () => {
    expect(p("Thanks\n\nOn Mon, Karthik wrote:\n> keep each company below 5%").classification).toBe("informational");
  });
  it("pause blocks entries; resume clears", () => {
    const r1 = applyChanges(DEFAULT_RULES, p("Pause new purchases until tomorrow's open").changes).rules;
    expect(entryBlockedBy(r1, "AAPL", at)).toBe("POLICY_PAUSE");
    expect(entryBlockedBy(r1, "AAPL", new Date("2026-12-16T14:31:00Z"))).toBeNull();
  });
});
