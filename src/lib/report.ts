// Pre-open report built from an immutable cutoff snapshot: only facts
// confirmed in (from, to]. Planned actions are labelled as plans.
import "server-only";
import { q, one } from "./db";
import { fmt, type Session } from "./calendar";
import { ASSIGNMENT } from "./config";

const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

export async function buildReport(env: string, from: Date, to: Date, sessionDate: string, type: "preopen" | "final", pilot: Session[], late: boolean) {
  const base = process.env.PUBLIC_BASE_URL ?? "";
  const items: { cycleId?: number; decisionId?: number; fillId?: string }[] = [];
  const lines: string[] = [];
  const health = await q(`select name, last_success, last_error from job_state where env=$1`, [env]);
  const degraded = health.filter((h) => h.last_error).map((h) => h.name);

  const fills = await q(`select f.*, d.reason, st.url, st.publisher, cy.id cyid from fills f left join cycles cy on cy.id=f.cycle_id
    left join decisions d on d.id=cy.decision_id left join events e on e.id=d.event_id left join stories st on st.id=e.primary_story_id
    where f.env=$1 and f.transacted_at > $2 and f.transacted_at <= $3 and f.observed_at <= $3 order by f.transacted_at`, [env, from, to]);
  const buys = fills.filter((f) => f.side === "buy"), sells = fills.filter((f) => f.side === "sell");
  for (const f of fills) items.push({ fillId: f.id, cycleId: f.cyid ?? undefined });

  const closed = await q(`select cy.*, d.reason from cycles cy join decisions d on d.id=cy.decision_id where cy.env=$1 and cy.state='closed' and cy.closed_at > $2 and cy.closed_at <= $3`, [env, from, to]);
  const totalClosed = await one(`select count(*)::int n from cycles where env=$1 and state='closed' and closed_at <= $2`, [env, to]);
  const open = await q(`select cy.*, d.reason from cycles cy join decisions d on d.id=cy.decision_id where cy.env=$1 and cy.state in ('open','exiting') and cy.first_fill_at <= $2`, [env, to]);
  const snap = await one(`select * from snapshots where env=$1 and observed_at <= $2 order by observed_at desc limit 1`, [env, to]);
  const decisions = await q(`select action, skip_code, count(*)::int n from decisions where env=$1 and created_at > $2 and created_at <= $3 group by 1,2`, [env, from, to]);
  const dupStories = await one(`select count(*)::int n from event_stories es join events e on e.id=es.event_id join stories st on st.id=es.story_id where e.env=$1 and st.id<>e.primary_story_id and st.discovered_at > $2 and st.discovered_at <= $3`, [env, from, to]);
  const pol = await q(`select version, diff, effective_at from policies where env=$1 and applied_at > $2 and applied_at <= $3 and version > 1 order by version`, [env, from, to]);
  const active = await one(`select version from policies where env=$1 and status='active' order by version desc limit 1`, [env]);
  const cost = await one(`select count(*)::int calls, sum(est_cost_usd) est from usage where env=$1 and at > $2 and at <= $3`, [env, from, to]);
  const incidents = await q(`select kind, detail from incidents where env=$1 and closed_at is null and opened_at <= $2 order by opened_at desc limit 5`, [env, to]);

  const head = `Through ${fmt(to, "America/New_York")} • ${fmt(to, "Asia/Kolkata")}`;
  const status = degraded.length ? `Degraded run: ${degraded.join(", ")} reported errors.` : "Run complete.";
  lines.push(`${type === "final" ? "Final recap" : "Pre-open"} | ${head}${late ? " | LATE" : ""}`, "", status);

  if (!buys.length && !sells.length) {
    const reviewed = decisions.reduce((a, d) => a + d.n, 0);
    const skips = decisions.filter((d) => d.action === "skip").map((d) => `${d.n} ${String(d.skip_code).toLowerCase().replace(/_/g, " ")}`);
    lines.push(`No buys or sells. ${reviewed} event${reviewed === 1 ? "" : "s"} evaluated${skips.length ? ` (${skips.join(", ")})` : ""}; ${dupStories?.n ?? 0} repeat stor${dupStories?.n === 1 ? "y" : "ies"} collapsed into existing events.`);
  }
  for (const f of buys) lines.push(`Bought ${Number(f.qty)} ${f.symbol} at ${usd(Number(f.price))} (${fmt(new Date(f.transacted_at), "America/New_York")}). Reason: ${f.reason ?? "—"} Source: ${f.url ?? "—"}`);
  for (const f of sells) lines.push(`Sold ${Number(f.qty)} ${f.symbol} at ${usd(Number(f.price))} (${fmt(new Date(f.transacted_at), "America/New_York")}).`);
  for (const cy of closed) {
    items.push({ cycleId: cy.id });
    lines.push(`Closed ${cy.symbol}: ${signed(Number(cy.realized_pnl))} realized (${cy.exit_cause ?? "exit"}). Review: ${base}/review/trades/${cy.id}`);
  }
  lines.push(`Completed trades: ${totalClosed?.n ?? 0}/20 target.`);
  if (open.length) lines.push(`Open positions: ${open.map((o) => `${o.symbol} (sell by ${fmt(new Date(o.deadline_at), "America/New_York")})`).join(", ")}.`);
  else lines.push("No open positions.");
  if (snap) {
    const eq = Number(snap.equity);
    lines.push(`Equity ${usd(eq)} (${signed(eq - ASSIGNMENT.startingEquity)} vs $100,000 start), cash ${usd(Number(snap.cash))}, as of ${fmt(new Date(snap.observed_at), "America/New_York")}.`);
  } else lines.push("Equity unavailable: no confirmed broker snapshot before cutoff.");
  if (pol.length) for (const p of pol) lines.push(`Policy v${p.version} applied: ${(p.diff as { text: string }[]).map((d) => d.text).join("; ")}.`);
  else lines.push(`No new instructions. Policy v${active?.version ?? 1} active.`);
  lines.push(`Operating cost: ${cost?.calls ?? 0} model call(s) on free-tier allowances; ${cost?.est ? `estimated equivalent ${usd(Number(cost.est))}` : "billed amount not verified"}. Hosting, database, scheduler and mail on free plans.`);
  if (incidents.length) lines.push(`Open exceptions: ${incidents.map((i) => i.kind).join(", ")}.`);
  const remaining = pilot.filter((s) => s.date >= sessionDate).length;
  if (type === "preopen") lines.push(`Plan for today (not yet executed): monitor news from the open, enter only on qualifying evidence within the mandate, and run mandatory exits. ${remaining} pilot session(s) remaining including today.`);
  lines.push("", `Dashboard: ${base}/review`);

  const subject = `[AC-${sessionDate.replace(/-/g, "")}] ${type === "final" ? "Final recap" : "Pre-open"} | ${head}${late ? " | LATE" : ""}`;
  const text = lines.join("\n");
  const html = `<div style="font-family:Georgia,serif;font-size:15px;line-height:1.5;color:#111;max-width:640px">${lines.map((l) => l ? `<p style="margin:0 0 8px">${esc(l).replace(/(https:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>` : "").join("")}</div>`;
  return {
    subject, text, html, items,
    snapshot: { from, to, fills: fills.map((f) => f.id), closed: closed.map((c) => c.id), open: open.map((o) => o.id), equity: snap?.equity ?? null, cash: snap?.cash ?? null, snapshotAt: snap?.observed_at ?? null, policyVersion: active?.version ?? 1 },
  };
}
