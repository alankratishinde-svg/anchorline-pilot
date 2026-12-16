// Pure portfolio arithmetic from ONE broker snapshot. No invented marks.
import Decimal from "decimal.js";

export type Snap = { observed_at: string | Date; equity: string; cash: string; long_value: string; positions: { symbol: string; qty: string; value: string; price: string }[] };

export function position(snap: Snap, start = 100000, openBuyCommitments = "0") {
  const eq = new Decimal(snap.equity), cash = new Decimal(snap.cash), long = new Decimal(snap.long_value);
  const com = new Decimal(openBuyCommitments);
  const diff = eq.sub(cash).sub(long);
  return {
    equity: eq.toFixed(2),
    change: eq.sub(start).toFixed(2),
    changePct: eq.sub(start).div(start).mul(100).toFixed(2),
    cash: cash.toFixed(2),
    invested: long.toFixed(2),
    commitments: com.toFixed(2),
    cashAfterCommitments: cash.sub(com).toFixed(2),
    investedPct: eq.gt(0) ? long.div(eq).mul(100).toFixed(1) : "0.0",
    // Equity should equal cash + long value in the same snapshot (long-only account).
    reconciles: diff.abs().lte(0.05),
    reconDiff: diff.toFixed(2),
    asOf: new Date(snap.observed_at).toISOString(),
  };
}

export function holdingDay(firstFillSession: string | null, today: string, sessions: { date: string }[]) {
  if (!firstFillSession) return null;
  const i = sessions.findIndex((s) => s.date === firstFillSession);
  const j = sessions.findIndex((s) => s.date >= today);
  if (i < 0 || j < 0) return null;
  return j - i + 1;
}
