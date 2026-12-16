import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { DecisionLearning } from "@/components/DecisionLearning";
import { usd, both, stopText } from "@/lib/format";

const WHY: Record<string, string> = {
  INVALID_OUTPUT: "The model's memo failed the schema check.",
  FABRICATED_EVIDENCE: "A quoted line was not found verbatim in the source.",
  FABRICATED_NUMBER: "A figure in the memo did not appear in the quoted evidence.",
  TICKER_CONFLICT: "The memo named a different company than the story.",
  MODEL_SKIP: "The analyst model found no checkable company-specific change.",
  NOT_POSITIVE: "The news was not positive for shareholders (long-only mandate).",
  WEAK_SIGNAL: "Materiality, directness or timing scored zero.",
  BELOW_THRESHOLD: "Score below the 0.65 entry threshold.",
  NO_TIME: "Not enough pilot sessions left for the thesis.",
  MODEL_FAILURE: "The model call failed twice; no decision was made.",
};

/** Skipped or refused candidate: same pattern as a trade, ending where action stopped. */
export default async function DecisionReview({ params }: PageProps<"/review/decisions/[decisionId]">) {
  const user = await requireRole(["reviewer"], "/review/decisions");
  const { decisionId } = await params;
  if (!/^\d+$/.test(decisionId)) notFound();
  const d = await one(`select * from decisions where id=$1 and env=$2`, [decisionId, appEnv()]);
  if (!d) notFound();
  const cy = await one(`select id from cycles where decision_id=$1 and state<>'void'`, [d.id]);
  if (cy) redirect(`/review/trades/${cy.id}`);
  const ev = await one(`select * from events where id=$1`, [d.event_id]);
  const story = await one(`select * from stories where id=$1`, [ev!.primary_story_id]);
  const others = await q(`select st.publisher, st.title, st.url, st.published_at from event_stories es join stories st on st.id=es.story_id where es.event_id=$1 and st.id<>$2 order by st.published_at`, [ev!.id, story!.id]);
  const refusals = await q(`select * from risk_checks where decision_id=$1 order by id`, [d.id]);
  const memo = (d.memo ?? {}) as Record<string, unknown>;
  const stop = d.action === "skip" ? `Stopped at research: ${d.skip_code}` : refusals.length ? `Stopped at risk: ${String(refusals[refusals.length - 1].refusal).split(":")[0]}` : "Eligible; awaiting entry window";

  return (
    <Shell user={user} path="/review/ledger">
      <p className="small"><Link href="/review/ledger?tab=skipped">← Skipped candidates</Link></p>
      <div className="eyebrow">Candidate review · {stop}</div>
      <h1>{ev!.ticker} · decision #{d.id}</h1>
      <p className="lede">{story!.title}</p>
      <p><a className="btn" href={story!.url} target="_blank" rel="noopener noreferrer">View original article</a></p>

      <div className="grid cols-2" style={{ marginTop: 18 }}>
        <section>
          <h2>Why action stopped</h2>
          <p className="memo">{d.action === "skip" ? (WHY[d.skip_code] ?? stopText(d.skip_code)) : refusals.length ? `Research approved; risk check refused: ${stopText(refusals[refusals.length - 1].refusal)}.` : "Research approved; not entered before the 3-hour window closed."}</p>
          <p>{d.reason}</p>
          {Array.isArray(memo.evidence) && (memo.evidence as { quote: string }[]).map((e, i) => <p key={i} className="quote">“{e.quote}”</p>)}
          {d.score !== null && <p className="small muted">Score {Number(d.score).toFixed(2)} (threshold 0.65) · source weight {Number(d.source_weight ?? 0).toFixed(2)} · {d.model} · {d.prompt_version}</p>}
        </section>
        <section>
          <h2>Trail</h2>
          <ol className="trail">
            <li className="done"><details open><summary>Published <span className="muted small">{both(story!.published_at)}</span></summary><div className="step-body">{story!.publisher}</div></details></li>
            <li className="done"><details><summary>Detected <span className="muted small">{both(story!.discovered_at)}</span></summary><div className="step-body">{others.length} repeat stor{others.length === 1 ? "y" : "ies"} grouped into this event:{others.map((o, i) => <div key={i} className="small"><a href={o.url} target="_blank" rel="noopener noreferrer">{o.publisher}: {o.title}</a></div>)}</div></details></li>
            <li className="done"><details><summary>Evaluated <span className="muted small">{both(d.created_at)}</span></summary><div className="step-body">{d.action === "skip" ? `Skip · ${d.skip_code}` : "Consider"}</div></details></li>
            {refusals.map((r) => {
              const a = (r.arithmetic ?? {}) as Record<string, string>;
              return (
                <li key={r.id} className="done"><details open><summary>Risk refused <span className="muted small">{both(r.created_at)}</span></summary>
                  <div className="step-body">
                    <p><strong>{r.refusal}</strong></p>
                    {a.equity && <dl className="kv small">
                      <dt>Cap room</dt><dd>{usd(a.capDollars)} − held {usd(a.held)} − pending {usd(a.pendingSameSymbol)} = {usd(a.nominalRoom)} → buffered {usd(a.bufferedRoom)}</dd>
                      <dt>Cash</dt><dd>{usd(a.cash)} − commitments {usd(a.commitments)} − reserve {usd(a.reserve)} = {usd(a.spendable)}</dd>
                      {a.spreadPct && <><dt>Spread</dt><dd>{a.spreadPct}%</dd></>}
                      {a.limitPrice && <><dt>Limit</dt><dd>{usd(a.limitPrice)}</dd></>}
                    </dl>}
                  </div></details></li>
              );
            })}
          </ol>
        </section>
      </div>
      <DecisionLearning env={appEnv()} decisionId={Number(d.id)} />
    </Shell>
  );
}
