import { describe, it, expect } from "vitest";
import { buildTradeView, cashReconciliation, fillSummary, type TradeRaw } from "@/lib/views/trade";

// Regression fixture modelled on an observed cycle. Fixture only; never product data.
const raw: TradeRaw = {
  cycle: { id: 1, symbol: "FIXT", state: "open", first_fill_at: "2026-12-15T14:56:10Z", deadline_at: "2026-12-17T21:00:00Z", closed_at: null },
  decision: { created_at: "2026-12-15T13:09:12Z", reason: "Sale completed.", score: 0.75, source_weight: 0.75, model: "m", prompt_version: "p", memo: { change: "Sold 56 facilities", counterRisk: "Reinvestment risk", evidence: [{ quote: "finalized the sale" }], materiality: 2, directness: 2, timing: 2 } },
  story: { published_at: "2026-12-15T12:50:00Z", discovered_at: "2026-12-15T13:05:00Z", publisher: "wire", title: "Sale", url: "https://example.org/a" },
  storyCount: 1,
  risk: { created_at: "2026-12-15T14:56:08Z", approved_qty: 305, limit_price: "16.39", approved_usd: "4998.95", arithmetic: { cash: "100000.00", commitments: "0.00", reserve: "1000.00", spendable: "98999.00", binding: "TARGET_SIZE" } },
  policyThen: { version: 1 }, policyNow: { version: 2 }, laterPolicies: [{ version: 2, diff: [{ text: "Stock limit changed from 10% to below 5%" }], applied_at: "2026-12-16T10:00:00Z" }],
  intents: [], orders: [{ id: "o1", side: "buy", qty: 305, status: "filled", submitted_at: "2026-12-15T14:56:09Z" }],
  fills: [
    { id: "f1", side: "buy", qty: 9, price: 16.37, transacted_at: "2026-12-15T14:56:10Z" },
    { id: "f2", side: "buy", qty: 282, price: 16.37, transacted_at: "2026-12-15T14:56:12Z" },
    { id: "f3", side: "buy", qty: 14, price: 16.37, transacted_at: "2026-12-15T14:56:12.8Z" },
  ],
  review: null, sourceWeightAtEntry: 0.75,
  reports: [{ id: 9, session_date: "2026-12-16", type: "preopen", status: "confirmed", created_at: "2026-12-16T13:55:00Z" }],
};

describe("transaction review: what was known then (Critical)", () => {
  const then = buildTradeView(raw, "then");
  const json = JSON.stringify(then);
  it("contains no fills, orders, reports, later policy or open state", () => {
    expect(then.execution).toBeNull();
    expect(then.policyChanges).toEqual([]);
    expect(json).not.toContain("16.37");
    expect(json).not.toContain("f2");
    expect(json).not.toContain("/review/reports/");
    expect(json).not.toContain("below 5%");
    expect(json).not.toMatch(/Open position|Closed/);
    expect(then.stateLabel).toBe("Approved · Awaiting execution at this point");
  });
  it("timeline stops at approval, in order", () => {
    expect(then.steps.map((s) => s.key)).toEqual(["published", "detected", "decided", "approved"]);
  });
});

describe("transaction review: reconciled now", () => {
  const now = buildTradeView(raw, "now");
  it("three fills total 305 shares and $4,992.85; $6.10 below limit, not profit", () => {
    expect(now.execution!.summary.filled).toBe("305");
    expect(now.execution!.summary.executedNotional).toBe("4992.85");
    expect(now.execution!.summary.limitNotionalOnFilled).toBe("4998.95");
    expect(now.execution!.summary.belowLimit).toBe("6.10");
    expect(now.execution!.held).toBe("305");
  });
  it("timeline is chronological with the report after the fills", () => {
    const keys = now.steps.map((s) => s.key);
    expect(keys.indexOf("fill-f3")).toBeLessThan(keys.indexOf("rep-9"));
    expect(keys.slice(0, 4)).toEqual(["published", "detected", "decided", "approved"]);
  });
});

describe("cash arithmetic", () => {
  it("$100,000 − $0 − $1,000 − $1 = $98,999 (implied allowance, validated)", () => {
    const c = cashReconciliation({ cash: "100000.00", commitments: "0.00", reserve: "1000.00", spendable: "98999.00" })!;
    expect(c.allowance).toBe("1.00");
    expect(c.difference).toBeNull();
    expect(c.allowanceLabel).toMatch(/Implied allowance/);
  });
  it("unexplained gap is shown, not relabelled", () => {
    const c = cashReconciliation({ cash: "100000.00", commitments: "0.00", reserve: "1000.00", spendable: "98990.00" })!;
    expect(c.allowance).toBeNull();
    expect(c.difference).toBe("10.00");
  });
});

describe("partial fills", () => {
  it("40 of 100 working → 40 filled, 60 pending", () => {
    const s = fillSummary(100, "10", [{ qty: "40", price: "10" }], "partially_filled");
    expect([s.filled, s.pending, s.unfilledClosed]).toEqual(["40", "60", "0"]);
  });
  it("after confirmed cancel → 40 filled, 60 cancelled, none pending", () => {
    const s = fillSummary(100, "10", [{ qty: "40", price: "10" }], "canceled");
    expect([s.filled, s.pending, s.unfilledClosed, s.unfilledStatus]).toEqual(["40", "0", "60", "canceled"]);
  });
});

import { position, holdingDay } from "@/lib/views/portfolio";
describe("portfolio snapshot arithmetic", () => {
  it("cash + invested reconciles to equity; commitments counted once", () => {
    const p = position({ observed_at: "2026-12-16T11:00:00Z", equity: "100013.73", cash: "95007.15", long_value: "5006.58", positions: [] }, 100000, "250.00");
    expect(p.reconciles).toBe(true);
    expect(p.change).toBe("13.73");
    expect(p.cashAfterCommitments).toBe("94757.15");
  });
  it("mismatch is flagged, not hidden", () => {
    expect(position({ observed_at: "2026-12-16T11:00:00Z", equity: "100100", cash: "95000", long_value: "5000", positions: [] }).reconciles).toBe(false);
  });
  it("holding day counts sessions", () => {
    const s = ["2026-12-15", "2026-12-16", "2026-12-17"].map((date) => ({ date }));
    expect(holdingDay("2026-12-15", "2026-12-16", s)).toBe(2);
  });
});
