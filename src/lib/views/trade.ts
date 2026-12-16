// Pure view model for the transaction review. The page renders ONLY what this returns,
// so "What was known then" cannot leak later facts into HTML, props or print.
import Decimal from "decimal.js";
import { RISK } from "../risk";

type Row = Record<string, unknown>;
const D = (x: unknown) => new Decimal(String(x ?? 0));
const t = (x: unknown) => (x ? new Date(String(x)) : null);

export type TradeRaw = {
  cycle: Row; decision: Row; story: Row; storyCount: number;
  risk: Row | null; policyThen: Row | null; policyNow: Row | null; laterPolicies: Row[];
  intents: Row[]; orders: Row[]; fills: Row[]; review: Row | null; sourceWeightAtEntry: number | null;
  reports: Row[];
};

export type Step = { key: string; label: string; at: string | null; state: "done" | "pending" | "failed"; detail: string; link?: { href: string; text: string } };

export type CashLine = { cash: string; commitments: string; reserve: string; allowance: string | null; allowanceLabel: string; spendable: string; difference: string | null };

/** cash − commitments − reserve − allowance = spendable, from the recorded arithmetic only. */
export function cashReconciliation(a: Record<string, string>): CashLine | null {
  if (!a.cash || !a.spendable) return null;
  const cash = D(a.cash), com = D(a.commitments), res = D(a.reserve), sp = D(a.spendable);
  if (a.feeAllowance !== undefined) {
    const diff = cash.sub(com).sub(res).sub(D(a.feeAllowance)).sub(sp);
    return { cash: cash.toFixed(2), commitments: com.toFixed(2), reserve: res.toFixed(2), allowance: D(a.feeAllowance).toFixed(2), allowanceLabel: "Fee allowance (recorded)", spendable: sp.toFixed(2), difference: diff.isZero() ? null : diff.toFixed(2) };
  }
  const implied = cash.sub(com).sub(res).sub(sp);
  // Older records did not store the allowance. Name it only when it equals the rule's allowance.
  if (implied.eq(RISK.feeAllowanceUsd))
    return { cash: cash.toFixed(2), commitments: com.toFixed(2), reserve: res.toFixed(2), allowance: implied.toFixed(2), allowanceLabel: "Implied allowance (matches the $1 fee-allowance rule; not a fee charged)", spendable: sp.toFixed(2), difference: null };
  return { cash: cash.toFixed(2), commitments: com.toFixed(2), reserve: res.toFixed(2), allowance: null, allowanceLabel: "Allowance not recorded", spendable: sp.toFixed(2), difference: implied.toFixed(2) };
}

export function fillSummary(approvedQty: number | null, limit: string | null, buys: { qty: string; price: string }[], orderStatus: string | null) {
  const qty = buys.reduce((a, f) => a.add(D(f.qty)), new Decimal(0));
  const cost = buys.reduce((a, f) => a.add(D(f.qty).mul(D(f.price))), new Decimal(0));
  const terminal = orderStatus ? ["filled", "canceled", "expired", "rejected"].includes(orderStatus) : false;
  const rest = approvedQty === null ? new Decimal(0) : D(approvedQty).sub(qty);
  const avg = qty.gt(0) ? cost.div(qty) : null;
  return {
    filled: qty.toString(),
    avg: avg ? avg.toFixed(4) : null,
    executedNotional: cost.toFixed(2),
    // Same quantity at the approved limit vs actual: a price variance, not a profit.
    limitNotionalOnFilled: limit && qty.gt(0) ? qty.mul(D(limit)).toFixed(2) : null,
    belowLimit: limit && qty.gt(0) ? qty.mul(D(limit)).sub(cost).toFixed(2) : null,
    pending: !terminal && rest.gt(0) ? rest.toString() : "0",
    unfilledClosed: terminal && rest.gt(0) ? rest.toString() : "0",
    unfilledStatus: terminal && rest.gt(0) ? orderStatus : null,
  };
}

export function buildTradeView(raw: TradeRaw, view: "then" | "now") {
  const { cycle, decision, story, risk } = raw;
  const approvedAt = t(risk?.created_at);
  const cutoff = approvedAt ?? t(decision.created_at)!;
  const memo = (decision.memo ?? {}) as Record<string, unknown>;
  const a = (risk?.arithmetic ?? {}) as Record<string, string>;

  const steps: Step[] = [
    { key: "published", label: "Published", at: String(t(story.published_at)?.toISOString()), state: "done", detail: `${story.publisher}: ${story.title}`, link: { href: String(story.url), text: "Original source" } },
    { key: "detected", label: "Detected", at: String(t(story.discovered_at)?.toISOString()), state: "done", detail: `${raw.storyCount} stor${raw.storyCount === 1 ? "y" : "ies"} grouped into one event.` },
    { key: "decided", label: "Research decision", at: String(t(decision.created_at)?.toISOString()), state: "done", detail: `Score ${Number(decision.score).toFixed(2)} against a 0.65 entry bar.` },
    { key: "approved", label: "Risk approved", at: approvedAt?.toISOString() ?? null, state: approvedAt ? "done" : "pending", detail: risk ? `${risk.approved_qty} shares at a limit of $${D(risk.limit_price).toFixed(2)} under policy v${raw.policyThen?.version ?? 1}. Binding rule: ${a.binding ?? "not recorded"}.` : "No approved risk check recorded." },
  ];

  if (view === "now") {
    for (const o of raw.orders) steps.push({ key: `sub-${o.id}`, label: o.side === "buy" ? "Order submitted" : "Exit order submitted", at: t(o.submitted_at)?.toISOString() ?? null, state: ["rejected"].includes(String(o.status)) ? "failed" : "done", detail: `${o.side} ${D(o.qty)} shares · broker status ${o.status}` });
    for (const f of raw.fills) steps.push({ key: `fill-${f.id}`, label: f.side === "buy" ? "Buy filled" : "Sell filled", at: t(f.transacted_at)!.toISOString(), state: "done", detail: `${D(f.qty)} shares at $${D(f.price).toFixed(2)}` });
    for (const r of raw.reports) steps.push({ key: `rep-${r.id}`, label: "Reported", at: t(r.created_at)!.toISOString(), state: r.status === "failed" ? "failed" : "done", detail: `${r.type === "final" ? "Final recap" : "Pre-open report"} for ${String(r.session_date).slice(0, 10)} · ${r.status}`, link: { href: `/review/reports/${r.id}`, text: "Open the report as sent" } });
    if (cycle.closed_at) steps.push({ key: "closed", label: "Closed", at: t(cycle.closed_at)!.toISOString(), state: "done", detail: `Flat; realized ${D(cycle.realized_pnl).toFixed(2)} USD (${cycle.exit_cause ?? "exit"}).` });
    if (raw.review) steps.push({ key: "learn", label: "Source weight updated", at: t(raw.review.created_at)!.toISOString(), state: "done", detail: `${Number(raw.review.prior_weight).toFixed(2)} → ${Number(raw.review.new_weight).toFixed(2)} after ${raw.review.n_after} closed outcome(s).` });
    if (!cycle.closed_at) steps.push({ key: "deadline", label: "Sell-by deadline", at: t(cycle.deadline_at)?.toISOString() ?? null, state: "pending", detail: "Mandatory exit begins 60 minutes before this close." });
  }
  // Chronological; events sharing a minute keep the order they were added in (lifecycle order).
  steps.sort((x, y) => (x.at && y.at ? new Date(x.at).getTime() - new Date(y.at).getTime() : 0));
  const visible = view === "then" ? steps.filter((s) => s.at && new Date(s.at) <= cutoff) : steps;

  const buys = raw.fills.filter((f) => f.side === "buy").map((f) => ({ qty: String(f.qty), price: String(f.price) }));
  const entryOrder = raw.orders.find((o) => o.side === "buy");
  const fs = view === "now" ? fillSummary(risk ? Number(risk.approved_qty) : null, risk ? String(risk.limit_price) : null, buys, entryOrder ? String(entryOrder.status) : null) : null;

  const sells = raw.fills.filter((f) => f.side === "sell");
  const held = view === "now" ? D(fs!.filled).sub(sells.reduce((s, f) => s.add(D(f.qty)), new Decimal(0))).toString() : null;

  const stateLabel = view === "then"
    ? (approvedAt ? "Approved · Awaiting execution at this point" : "Decided · Not yet approved at this point")
    : cycle.state === "closed" ? "Closed" : cycle.state === "void" ? "Void · no shares filled" : cycle.state === "exiting" ? "Exiting" : cycle.state === "open" ? "Open position" : "Pending";

  return {
    view,
    cycleId: String(cycle.id),
    symbol: String(cycle.symbol),
    stateLabel,
    asOf: view === "then" ? cutoff.toISOString() : null,
    source: { url: String(story.url), publisher: String(story.publisher), title: String(story.title) },
    memo: {
      whatChanged: (memo.change as string) || null,
      whyItMattered: (memo.companyImpact as string) || (decision.reason as string) || null,
      horizon: memo.horizonSessions ? Number(memo.horizonSessions) : null,
      whyThreeSessions: null as string | null, // not a stored field; page says so
      risk: (memo.counterRisk as string) || null,
      reason: String(decision.reason),
      evidence: Array.isArray(memo.evidence) ? (memo.evidence as { quote: string }[]).map((e) => e.quote) : [],
      scores: { materiality: memo.materiality as number, directness: memo.directness as number, timing: memo.timing as number },
      score: Number(decision.score), weight: Number(decision.source_weight), model: String(decision.model), prompt: String(decision.prompt_version),
    },
    risk: risk ? {
      approvedQty: Number(risk.approved_qty), limit: D(risk.limit_price).toFixed(2), approvedUsd: D(risk.approved_usd).toFixed(2),
      policyVersion: Number(raw.policyThen?.version ?? 1), a, cash: cashReconciliation(a),
    } : null,
    policyChanges: view === "now" ? raw.laterPolicies.map((p) => ({ version: Number(p.version), text: ((p.diff ?? []) as { text: string }[]).map((x) => x.text).join("; "), appliedAt: t(p.applied_at)?.toISOString() ?? null })) : [],
    execution: view === "now" ? {
      fills: raw.fills.map((f) => ({ id: String(f.id), side: String(f.side), qty: D(f.qty).toString(), price: D(f.price).toFixed(2), at: t(f.transacted_at)!.toISOString() })),
      summary: fs!, held: held!, deadline: t(cycle.deadline_at)?.toISOString() ?? null,
      realized: cycle.state === "closed" ? D(cycle.realized_pnl).toFixed(2) : null,
      review: raw.review ? { prior: Number(raw.review.prior_weight), next: Number(raw.review.new_weight), n: Number(raw.review.n_after), confounders: (raw.review.confounders as string) ?? null } : null,
      reports: raw.reports.map((r) => ({ id: String(r.id), label: `${String(r.session_date).slice(0, 10)} ${r.type === "final" ? "final recap" : "pre-open"}`, status: String(r.status) })),
    } : null,
    steps: visible,
  };
}
export type TradeView = ReturnType<typeof buildTradeView>;
