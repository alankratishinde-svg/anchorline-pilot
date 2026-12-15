// Deterministic risk contract. Pure: no I/O, no model input. Every number it
// uses is returned in `arithmetic` so the review screen can show the working.
import Decimal from "decimal.js";

export type Rules = {
  cap: number;                 // fraction of equity, <= 0.10
  capStrict: boolean;          // "below 5%" => holding must stay strictly under
  cashReserveUsd: number;      // policy floor (0 = default only)
  maxHoldSessions: number;     // <= 3
  blockedSymbols: { symbol: string; until: string | null }[];
  entriesPausedUntil: string | null;   // ISO; null = not paused
  entryWindowEt: { start: string; end: string } | null; // narrower hours, "HH:MM"
};

export const DEFAULT_RULES: Rules = {
  cap: 0.1,
  capStrict: false,
  cashReserveUsd: 0,
  maxHoldSessions: 3,
  blockedSymbols: [],
  entriesPausedUntil: null,
  entryWindowEt: null,
};

export const RISK = {
  bufferPct: 0.0025,        // headroom buffer, fraction of equity
  targetPct: 0.05,          // per fresh event
  reserveFloorUsd: 1000,
  reservePct: 0.01,
  maxQuoteAgeSec: 60,
  maxSpreadPct: 0.005,
  limitSlippagePct: 0.001,  // buy limit = ask * (1 + this), rounded up to tick
  feeAllowanceUsd: 1,       // Alpaca charges no commission on equities; keep a token allowance for regulatory fees
};

export type RiskInput = {
  equity: string;                 // broker total equity
  cash: string;                   // broker cash
  heldShares: string;             // same symbol
  conservativeMark: string;       // max(last, bid, ask) for exposure
  pendingBuyNotional: string;     // open buy orders same symbol, remaining qty * limit
  allPendingBuyNotional: string;  // all symbols, unfilled buy commitments
  unsubmittedReservations: string;// approved intents not yet at broker (all symbols)
  sameSymbolReservations: string;
  bid: string | null;
  ask: string | null;
  quoteAgeSec: number | null;
  requestedUsd?: string;
  hasActiveCycle: boolean;
  rules: Rules;
};

export type RiskResult =
  | { ok: true; qty: number; limitPrice: string; approvedUsd: string; arithmetic: Record<string, string> }
  | { ok: false; refusal: string; arithmetic: Record<string, string> };

const D = (x: string | number) => new Decimal(x);

export function tickSize(price: Decimal): Decimal {
  return price.gte(1) ? D("0.01") : D("0.0001");
}

export function roundUpToTick(price: Decimal): Decimal {
  const t = tickSize(price);
  return price.div(t).ceil().mul(t);
}

export function sizeEntry(i: RiskInput): RiskResult {
  const a: Record<string, string> = {};
  const fail = (refusal: string): RiskResult => ({ ok: false, refusal, arithmetic: a });

  if (i.hasActiveCycle) return fail("ACTIVE_CYCLE: one active cycle per symbol");

  const E = D(i.equity);
  a.equity = E.toFixed(2);
  if (!E.isFinite() || E.lte(0)) return fail("EQUITY_INVALID: equity missing or not positive");

  const c = Decimal.min(D(0.1), D(i.rules.cap));
  a.cap = c.toString();
  const H = D(i.heldShares).mul(D(i.conservativeMark));
  const P = D(i.pendingBuyNotional).add(D(i.sameSymbolReservations));
  a.capDollars = c.mul(E).toFixed(2);
  a.held = H.toFixed(2);
  a.pendingSameSymbol = P.toFixed(2);
  const nominalRoom = Decimal.max(0, c.mul(E).sub(H).sub(P));
  a.nominalRoom = nominalRoom.toFixed(2);
  const buffer = E.mul(RISK.bufferPct);
  a.buffer = buffer.toFixed(2);
  const bufferedRoom = Decimal.max(0, nominalRoom.sub(buffer));
  a.bufferedRoom = bufferedRoom.toFixed(2);

  const reserve = Decimal.max(D(RISK.reserveFloorUsd), E.mul(RISK.reservePct), D(i.rules.cashReserveUsd));
  a.reserve = reserve.toFixed(2);
  const spendable = D(i.cash)
    .sub(D(i.allPendingBuyNotional))
    .sub(D(i.unsubmittedReservations))
    .sub(RISK.feeAllowanceUsd)
    .sub(reserve);
  a.cash = D(i.cash).toFixed(2);
  a.commitments = D(i.allPendingBuyNotional).add(D(i.unsubmittedReservations)).toFixed(2);
  a.spendable = spendable.toFixed(2);
  const target = E.mul(RISK.targetPct);
  a.target = target.toFixed(2);

  if (i.ask === null || i.bid === null) return fail("NO_QUOTE: missing executable bid/ask");
  if (i.quoteAgeSec === null || i.quoteAgeSec > RISK.maxQuoteAgeSec)
    return fail(`STALE_QUOTE: quote age ${i.quoteAgeSec ?? "unknown"}s > ${RISK.maxQuoteAgeSec}s`);
  const ask = D(i.ask), bid = D(i.bid);
  if (ask.lte(0) || bid.lte(0) || bid.gt(ask)) return fail("BAD_QUOTE: crossed or non-positive quote");
  const mid = ask.add(bid).div(2);
  const spread = ask.sub(bid).div(mid);
  a.spreadPct = spread.mul(100).toFixed(3);
  if (spread.gt(RISK.maxSpreadPct)) return fail(`WIDE_SPREAD: ${a.spreadPct}% > ${RISK.maxSpreadPct * 100}%`);

  const limit = roundUpToTick(ask.mul(1 + RISK.limitSlippagePct));
  a.limitPrice = limit.toFixed(4);

  const candidates: [string, Decimal][] = [
    ["BUFFERED_CAP_ROOM", bufferedRoom],
    ["SPENDABLE_CASH", spendable],
    ["TARGET_SIZE", target],
  ];
  if (i.requestedUsd) candidates.push(["REQUESTED", D(i.requestedUsd)]);
  let [binding, size] = candidates[0];
  for (const [k, v] of candidates) if (v.lt(size)) [binding, size] = [k, v];
  a.binding = binding;
  a.size = Decimal.max(0, size).toFixed(2);

  const qty = Decimal.max(0, size).div(limit).floor();
  a.qty = qty.toString();
  if (qty.lt(1)) {
    if (binding === "SPENDABLE_CASH") return fail(`CASH_RESERVE: spendable $${a.spendable} cannot fund one share at $${a.limitPrice}`);
    if (binding === "BUFFERED_CAP_ROOM") return fail(`CONCENTRATION: buffered room $${a.bufferedRoom} cannot fund one share at $${a.limitPrice}`);
    return fail(`SIZE_TOO_SMALL: $${a.size} < one share at $${a.limitPrice}`);
  }
  const notional = qty.mul(limit);
  a.notionalAtLimit = notional.toFixed(2);
  // Post-trade invariants, checked independently of the min() above.
  const postExposure = H.add(P).add(notional);
  a.postExposurePct = postExposure.div(E).mul(100).toFixed(3);
  if (i.rules.capStrict ? postExposure.gte(c.mul(E)) : postExposure.gt(c.mul(E)))
    return fail("CONCENTRATION: post-trade exposure would breach cap");
  const postCash = D(i.cash).sub(D(i.allPendingBuyNotional)).sub(D(i.unsubmittedReservations)).sub(notional);
  a.postCash = postCash.toFixed(2);
  if (postCash.lt(reserve)) return fail("CASH_RESERVE: post-trade cash below reserve");

  return { ok: true, qty: qty.toNumber(), limitPrice: limit.toFixed(4), approvedUsd: notional.toFixed(2), arithmetic: a };
}

/** Weighted average + realized P&L from actual fills, decimal arithmetic. */
export function realized(fills: { side: string; qty: string; price: string }[], fees = "0") {
  let boughtQty = D(0), boughtCost = D(0), soldQty = D(0), proceeds = D(0);
  for (const f of fills) {
    const q = D(f.qty), p = D(f.price);
    if (f.side === "buy") { boughtQty = boughtQty.add(q); boughtCost = boughtCost.add(q.mul(p)); }
    else { soldQty = soldQty.add(q); proceeds = proceeds.add(q.mul(p)); }
  }
  const flat = boughtQty.gt(0) && boughtQty.eq(soldQty);
  return {
    boughtQty: boughtQty.toString(),
    soldQty: soldQty.toString(),
    held: boughtQty.sub(soldQty).toString(),
    avgBuy: boughtQty.gt(0) ? boughtCost.div(boughtQty).toFixed(4) : null,
    avgSell: soldQty.gt(0) ? proceeds.div(soldQty).toFixed(4) : null,
    flat,
    pnl: flat ? proceeds.sub(boughtCost).sub(D(fees)).toFixed(4) : null,
  };
}
