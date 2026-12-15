import { describe, it, expect } from "vitest";
import { sizeEntry, realized, DEFAULT_RULES, type RiskInput } from "@/lib/risk";

const base: RiskInput = {
  equity: "100000", cash: "100000", heldShares: "0", conservativeMark: "50",
  pendingBuyNotional: "0", allPendingBuyNotional: "0", unsubmittedReservations: "0", sameSymbolReservations: "0",
  bid: "49.99", ask: "50.00", quoteAgeSec: 5, hasActiveCycle: false, rules: DEFAULT_RULES,
};

describe("risk contract (Critical)", () => {
  it("reproduces $1,000 nominal / $750 buffered room example", () => {
    // held $7k (140 sh @ $50), pending $2k, request $5k
    const r = sizeEntry({ ...base, heldShares: "140", pendingBuyNotional: "2000", requestedUsd: "5000", hasActiveCycle: false });
    expect(r.arithmetic.nominalRoom).toBe("1000.00");
    expect(r.arithmetic.bufferedRoom).toBe("750.00");
    expect(r.arithmetic.binding).toBe("BUFFERED_CAP_ROOM");
    expect(r.ok && r.qty).toBe(14); // 750 / 50.05 = 14.98 -> 14
  });
  it("rejects second entry with active cycle even with room", () => {
    const r = sizeEntry({ ...base, hasActiveCycle: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal).toMatch(/ACTIVE_CYCLE/);
  });
  it("rejects at cap", () => {
    const r = sizeEntry({ ...base, heldShares: "200" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal).toMatch(/CONCENTRATION/);
  });
  it("rejects zero cash", () => {
    const r = sizeEntry({ ...base, cash: "0" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal).toMatch(/CASH_RESERVE/);
  });
  it("competing reservations cannot overspend", () => {
    const r = sizeEntry({ ...base, cash: "5500", unsubmittedReservations: "4500" });
    expect(r.ok).toBe(false);
  });
  it("cap 5% strict respected", () => {
    const r = sizeEntry({ ...base, rules: { ...DEFAULT_RULES, cap: 0.05, capStrict: true } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(Number(r.approvedUsd)).toBeLessThan(5000);
  });
  it("target 5% bounds size", () => {
    const r = sizeEntry(base);
    expect(r.ok && Number(r.approvedUsd)).toBeLessThanOrEqual(5000);
  });
  it("stale quote / wide spread / missing ask rejected", () => {
    expect(sizeEntry({ ...base, quoteAgeSec: 61 }).ok).toBe(false);
    expect(sizeEntry({ ...base, bid: "49", ask: "50" }).ok).toBe(false);
    expect(sizeEntry({ ...base, ask: null }).ok).toBe(false);
  });
  it("policy cap never above 10%", () => {
    const r = sizeEntry({ ...base, rules: { ...DEFAULT_RULES, cap: 0.5 } });
    expect(r.arithmetic.cap).toBe("0.1");
  });
});

describe("cycle math", () => {
  it("one buy and three partial sales: not flat until fully sold, then exact P&L", () => {
    const f = [{ side: "buy", qty: "100", price: "50" }, { side: "sell", qty: "30", price: "51" }, { side: "sell", qty: "30", price: "52" }];
    expect(realized(f).flat).toBe(false);
    const all = [...f, { side: "sell", qty: "40", price: "49.5" }];
    const r = realized(all);
    expect(r.flat).toBe(true);
    expect(r.pnl).toBe("70.0000"); // 1530+1560+1980-5000
  });
  it("split buy fills weighted", () => {
    expect(realized([{ side: "buy", qty: "40", price: "50" }, { side: "buy", qty: "60", price: "51" }]).avgBuy).toBe("50.6000");
  });
});
