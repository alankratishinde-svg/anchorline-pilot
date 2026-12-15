import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { realized } from "@/lib/risk";
import { Shell } from "@/components/Shell";
import { PrintButton } from "@/components/PrintButton";
import { usd, signedUsd, shares, both, et } from "@/lib/format";

type Step = { key: string; label: string; at: Date | null; body: React.ReactNode };

export default async function TradeReview({ params, searchParams }: PageProps<"/review/trades/[cycleId]">) {
  const user = await requireRole(["reviewer"], "/review/trades");
  const { cycleId } = await params;
  const sp = await searchParams;
  const view = sp.view === "now" ? "now" : "then";
  if (!/^\d+$/.test(cycleId)) notFound();
  const env = appEnv();

  const cy = await one(`select * from cycles where id=$1 and env=$2`, [cycleId, env]);
  if (!cy) notFound();
  const d = await one(`select * from decisions where id=$1`, [cy.decision_id]);
  const ev = await one(`select * from events where id=$1`, [d!.event_id]);
  const story = await one(`select * from stories where id=$1`, [ev!.primary_story_id]);
  const repeats = await one(`select count(*)::int n from event_stories where event_id=$1`, [ev!.id]);
  const rc = await one(`select * from risk_checks where decision_id=$1 and refusal is null order by id limit 1`, [d!.id]);
  const polThen = rc?.policy_id ? await one(`select version, rules, diff, applied_at from policies where id=$1`, [rc.policy_id]) : null;
  const polNow = await one(`select version, rules, diff, applied_at, message_id from policies where env=$1 and status='active' order by version desc limit 1`, [env]);
  const changed = polNow && polThen && polNow.version !== polThen.version
    ? await q(`select version, diff, received_at, effective_at, applied_at from policies where env=$1 and version > $2 and version <= $3 order by version`, [env, polThen.version, polNow.version]) : [];
  const intents = await q(`select * from intents where cycle_id=$1 order by id`, [cy.id]);
  const orders = await q(`select b.* from broker_orders b join intents i on i.id=b.intent_id where i.cycle_id=$1 order by b.submitted_at`, [cy.id]);
  const fills = await q(`select * from fills where cycle_id=$1 order by transacted_at`, [cy.id]);
  const review = await one(`select * from source_reviews where cycle_id=$1`, [cy.id]);
  const sv = d!.source_version_id ? await one(`select weight from source_versions where id=$1`, [d!.source_version_id]) : null;
  const reports = await q(`select distinct r.id, r.session_date, r.type, r.status, r.created_at from reports r join report_items ri on ri.report_id=r.id where ri.cycle_id=$1 order by r.created_at`, [cy.id]);

  const memo = (d!.memo ?? {}) as Record<string, unknown>;
  const entry = intents.find((i) => i.leg === "entry");
  const entryOrder = orders.find((o) => o.side === "buy");
  const r = realized(fills.map((f) => ({ side: f.side, qty: String(f.qty), price: String(f.price) })));
  const requested = entry ? Number(entry.qty) : null;
  const filledBuy = Number(r.boughtQty);
  const buyTerminal = entryOrder && ["filled", "canceled", "expired", "rejected"].includes(entryOrder.status);
  const remaining = requested !== null ? requested - filledBuy : null;
  const a = (rc?.arithmetic ?? {}) as Record<string, string>;
  const firstFill = fills.find((f) => f.side === "buy");

  const fillState = requested === null ? "No order" :
    filledBuy === 0 ? (buyTerminal ? `0 of ${requested} filled · order ${entryOrder!.status}` : `Working · 0 of ${requested} shares`) :
    filledBuy < requested ? (buyTerminal ? `${shares(filledBuy)} filled · ${shares(remaining!)} ${entryOrder!.status === "canceled" ? "cancelled" : entryOrder!.status} · ${shares(r.held)} held` : `Partially filled · ${shares(filledBuy)} of ${requested} shares · ${shares(remaining!)} pending`) :
    `Filled · ${shares(filledBuy)} of ${requested} shares`;

  const steps: Step[] = [
    { key: "published", label: "Published", at: story!.published_at, body: <><p>{story!.publisher} · <a href={story!.url} rel="noopener noreferrer" target="_blank">{story!.title}</a></p><p className="muted small">Story #{story!.id} · provider id {story!.provider_id} · {repeats!.n} stor{repeats!.n === 1 ? "y" : "ies"} grouped into event #{ev!.id}</p></> },
    { key: "detected", label: "Detected", at: story!.discovered_at, body: <p>Ingested by the news job. Detection lag {Math.round((new Date(story!.discovered_at).getTime() - new Date(story!.published_at).getTime()) / 60000)} min.</p> },
    { key: "approved", label: "Approved", at: rc?.created_at ?? null, body: rc ? <p>Risk check #{rc.id} approved {rc.approved_qty} shares, limit {usd(rc.limit_price)}, under policy v{polThen?.version ?? 1}. Binding constraint: {a.binding ?? "—"}.</p> : <p className="muted">No approved risk check.</p> },
    { key: "submitted", label: "Submitted", at: entryOrder?.submitted_at ?? null, body: entryOrder ? <p>Broker order <span className="mono">{entryOrder.id}</span> · client id <span className="mono">{entryOrder.client_order_id}</span> · status {entryOrder.status}</p> : <p className="muted">Not yet at the broker.</p> },
    { key: "filled", label: "Filled", at: firstFill?.transacted_at ?? null, body: fills.filter((f) => f.side === "buy").length ? <ul>{fills.filter((f) => f.side === "buy").map((f) => <li key={f.id} className="num">{shares(f.qty)} @ {usd(f.price)} · {et(f.transacted_at)} · <span className="mono">{f.id}</span></li>)}</ul> : <p className="muted">No confirmed fill.</p> },
    { key: "closed", label: "Closed", at: cy.closed_at, body: cy.closed_at ? <p>Flat. Realized {signedUsd(cy.realized_pnl)} ({cy.exit_cause ?? "exit"}).</p> : <p className="muted">Open. Sell-by {both(cy.deadline_at)}.</p> },
    { key: "reported", label: "Reported", at: reports[0]?.created_at ?? null, body: reports.length ? <ul>{reports.map((rp) => <li key={rp.id}><Link href={`/review/reports/${rp.id}`}>{rp.type} report for {String(rp.session_date).slice(0, 10)}</Link> · {rp.status}</li>)}</ul> : <p className="muted">Awaiting next report.</p> },
  ];

  const head = `${cy.symbol} · cycle #${cy.id}`;
  const status = cy.state === "closed" ? "Closed" : cy.state === "void" ? "Void (no fills)" : cy.state === "exiting" ? "Exiting" : cy.state === "open" ? "Open" : "Pending";

  return (
    <Shell user={user} path="/review/ledger">
      <p className="small no-print"><Link href={`/review/ledger${sp.back ? `?${decodeURIComponent(String(sp.back))}` : ""}`}>← Decision ledger</Link></p>
      <div className="grid cols-2" style={{ alignItems: "end" }}>
        <div>
          <div className="eyebrow">Transaction review · {status}</div>
          <h1>{head}</h1>
          <p className="lede">{String(memo.change ?? story!.title)}</p>
        </div>
        <div className="stat" style={{ textAlign: "right" }}>
          <div className="k">{cy.state === "closed" ? "Net result" : "Outstanding exposure"}</div>
          <div className="v">{cy.state === "closed" ? signedUsd(cy.realized_pnl) : `${shares(r.held)} sh`}</div>
          <div className="s">Data as of {both(new Date())}</div>
          <p style={{ marginTop: 10 }}><a className="btn" href={story!.url} target="_blank" rel="noopener noreferrer">View original disclosure</a></p>
        </div>
      </div>

      <div className="seg no-print" role="group" aria-label="Evidence view" style={{ marginTop: 18 }}>
        <Link href={`?view=then`} aria-current={view === "then"}>What was known then</Link>
        <Link href={`?view=now`} aria-current={view === "now"}>Reconciled now</Link>
      </div>

      <div className="grid cols-2" style={{ marginTop: 22 }}>
        <section>
          <h2>Decision memo, frozen at entry</h2>
          <p className="memo">{d!.reason}</p>
          <p><strong>Counter-risk.</strong> {String(memo.counterRisk ?? "—")}</p>
          {Array.isArray(memo.evidence) && (memo.evidence as { quote: string }[]).map((e, i) => <p key={i} className="quote">“{e.quote}”</p>)}
          <p className="small muted">Score {Number(d!.score).toFixed(2)} = (materiality {String(memo.materiality)} + directness {String(memo.directness)} + timing {String(memo.timing)}) / 6 × source weight {Number(d!.source_weight).toFixed(2)} · model {d!.model} · prompt {d!.prompt_version}</p>
        </section>
        <section aria-labelledby="amounts">
          <h2 id="amounts">Approved / Filled / Remaining</h2>
          <p className="figure" style={{ fontSize: 18 }} role="status">{fillState}</p>
          <dl className="kv">
            <dt>Approved</dt><dd>{rc ? `${rc.approved_qty} sh · ${usd(rc.approved_usd)} at limit ${usd(rc.limit_price)}` : "—"}</dd>
            <dt>Filled (avg)</dt><dd>{filledBuy ? `${shares(filledBuy)} sh @ ${usd(r.avgBuy)}` : "— Price pending"}</dd>
            <dt>Policy</dt><dd>v{polThen?.version ?? 1} at decision{view === "now" && polNow && polNow.version !== polThen?.version ? ` · v${polNow.version} now` : ""}</dd>
            <dt>Equity used</dt><dd>{usd(a.equity)}</dd>
            <dt>Cap room</dt><dd>{usd(a.capDollars)} − held {usd(a.held)} − pending {usd(a.pendingSameSymbol)} = {usd(a.nominalRoom)}; less buffer {usd(a.buffer)} = {usd(a.bufferedRoom)}</dd>
            <dt>Cash</dt><dd>{usd(a.cash)} − commitments {usd(a.commitments)} − reserve {usd(a.reserve)} = spendable {usd(a.spendable)}</dd>
            <dt>Target</dt><dd>{usd(a.target)} (5% of equity)</dd>
            <dt>Binding</dt><dd>{a.binding ?? "—"} → {a.qty ?? "—"} sh; post-trade exposure {a.postExposurePct ?? "—"}%</dd>
          </dl>
          {view === "now" && changed.length > 0 && (
            <div className="banner" style={{ marginTop: 14 }}>
              <strong>Policy changed after this decision.</strong>
              {changed.map((p) => <p key={p.version} className="small">v{p.version}: {(p.diff as { text: string }[]).map((x) => x.text).join("; ")} · received {both(p.received_at)} · applied {both(p.applied_at)}</p>)}
              <p className="small">The approval above stands as originally made; later limits apply to later actions only.</p>
            </div>
          )}
        </section>
      </div>

      <section className="block">
        <h2>Evidence trail</h2>
        <ol className="trail" style={{ marginTop: 12 }}>
          {steps.filter((s) => view === "now" || ["published", "detected", "approved"].includes(s.key)).map((s) => (
            <li key={s.key} className={s.at ? "done" : "pending"}>
              <details open={s.key === "published"}>
                <summary><span style={{ minWidth: 96 }}>{s.label}</span><span className="muted small num">{s.at ? both(s.at) : "pending"}</span></summary>
                <div className="step-body">{s.body}</div>
              </details>
            </li>
          ))}
        </ol>
        {view === "then" && <p className="small muted">Showing only what was known when the order was approved. Switch to “Reconciled now” for fills, exit and reports.</p>}
      </section>

      {view === "now" && (
        <section className="block">
          <h2>Exit and result</h2>
          <table className="records">
            <thead><tr><th>Side</th><th className="n">Shares</th><th className="n">Price</th><th>Time</th><th>Execution id</th></tr></thead>
            <tbody>{fills.map((f) => <tr key={f.id}><td data-label="Side">{f.side}</td><td data-label="Shares" className="n">{shares(f.qty)}</td><td data-label="Price" className="n">{usd(f.price)}</td><td data-label="Time">{et(f.transacted_at)}</td><td data-label="Execution id" className="mono">{f.id}</td></tr>)}</tbody>
          </table>
          <p className="num" style={{ marginTop: 10 }}>
            {r.flat ? <>Net = proceeds {usd(Number(r.soldQty) * Number(r.avgSell))} − cost {usd(Number(r.boughtQty) * Number(r.avgBuy))} = <strong>{signedUsd(r.pnl)}</strong> (no commissions on Alpaca paper equities).</> : <>Held {shares(r.held)} shares; result pending until flat.</>}
          </p>
          <p>Source weight: {sv ? Number(sv.weight).toFixed(2) : "—"} at entry{review ? <> → {Number(review.new_weight).toFixed(2)} after this close (reward {Number(review.reward)}, n={review.n_after}{review.confounders ? `; confounders: ${review.confounders}` : ""}).</> : " · no update until the cycle closes."}</p>
          <p className="small">Reported to Karthik: {reports.length ? reports.map((rp) => <Link key={rp.id} href={`/review/reports/${rp.id}`} style={{ marginRight: 10 }}>{String(rp.session_date).slice(0, 10)} {rp.type}</Link>) : "Awaiting next report"}</p>
        </section>
      )}
      <p className="no-print small" style={{ marginTop: 24 }}><PrintButton /> <span className="muted">Prints broker and story ids only; no credentials are stored here.</span></p>
    </Shell>
  );
}
