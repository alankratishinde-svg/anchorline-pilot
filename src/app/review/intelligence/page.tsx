import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { stopText, both } from "@/lib/format";

const GROUPS: [string, string[]][] = [
  ["Weak or unclear evidence", ["MODEL_SKIP", "WEAK_SIGNAL", "BELOW_THRESHOLD", "NOT_POSITIVE"]],
  ["Failed integrity checks", ["FABRICATED_EVIDENCE", "FABRICATED_NUMBER", "TICKER_CONFLICT"]],
  ["Not enough time left", ["NO_TIME"]],
  ["Analysis incomplete · response format invalid", ["INVALID_OUTPUT"]],
  ["Model setup failure (unscored)", ["MODEL_FAILURE"]],
];

export default async function Intelligence({ searchParams }: PageProps<"/review/intelligence">) {
  const user = await requireRole(["reviewer"], "/review/intelligence");
  const sp = await searchParams;
  const env = appEnv();
  const session = typeof sp.session === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.session) ? sp.session : "";
  // Cohort: decisions/events whose story was published on the selected ET date (or all).
  const cohort = `($2 = '' or (st.published_at at time zone 'America/New_York')::date::text = $2)`;
  const [f, skips, risk, sources, nonUs, sessions] = await Promise.all([
    one(`select
      (select count(*)::int from stories st where st.env=$1 and ${cohort}) stories,
      (select count(*)::int from events e join stories st on st.id=e.primary_story_id where e.env=$1 and ${cohort}) events,
      (select count(*)::int from events e join stories st on st.id=e.primary_story_id where e.env=$1 and e.ticker ~ '^[A-Z]{1,5}$' and ${cohort}) us_shape,
      (select count(*)::int from events e join stories st on st.id=e.primary_story_id where e.env=$1 and e.status='new' and ${cohort}) queued,
      (select count(*)::int from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where d.env=$1 and ${cohort}) decided,
      (select count(*)::int from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where d.env=$1 and coalesce(d.skip_code,'') not in ('MODEL_FAILURE','INVALID_OUTPUT') and ${cohort}) analysed,
      (select count(*)::int from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where d.env=$1 and d.action='consider' and ${cohort}) qualified,
      (select count(distinct rc.decision_id)::int from risk_checks rc join decisions d on d.id=rc.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where d.env=$1 and rc.refusal is null and ${cohort}) approved,
      (select count(distinct cy.id)::int from broker_orders b join intents i on i.id=b.intent_id join cycles cy on cy.id=i.cycle_id join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where b.env=$1 and i.leg='entry' and ${cohort}) submitted,
      (select count(*)::int from cycles cy join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where cy.env=$1 and cy.state in ('open','exiting') and ${cohort}) open,
      (select count(*)::int from cycles cy join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where cy.env=$1 and cy.state='closed' and ${cohort}) closed,
      (select count(*)::int from event_stories es join events e on e.id=es.event_id join stories st on st.id=es.story_id where e.env=$1 and st.id<>e.primary_story_id and ${cohort}) repeats`, [env, session]),
    q(`select coalesce(d.skip_code,'PASSED') k, count(*)::int n from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where d.env=$1 and ${cohort} group by 1`, [env, session]),
    q(`select split_part(rc.refusal, ':', 1) k, count(distinct rc.decision_id)::int n from risk_checks rc join decisions d on d.id=rc.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id
       where d.env=$1 and rc.refusal is not null and ${cohort} and not exists (select 1 from risk_checks r2 where r2.decision_id=rc.decision_id and r2.refusal is null) group by 1 order by 2 desc`, [env, session]),
    q(`select s.id, s.publisher, s.kind, s.initial_weight, v.weight latest, v.n, v.created_at,
         (select count(*)::int from source_reviews r where r.source_id=s.id) reviews,
         (select count(*)::int from decisions d where d.env=$1 and d.source_version_id in (select id from source_versions where source_id=s.id)) used
       from sources s join lateral (select * from source_versions sv where sv.source_id=s.id order by id desc limit 1) v on true order by s.initial_weight desc`, [env]),
    one(`select count(*)::int events, count(d.id)::int calls from events e left join decisions d on d.event_id=e.id where e.env=$1 and e.ticker !~ '^[A-Z]{1,5}$'`, [env]),
    q(`select distinct (published_at at time zone 'America/New_York')::date::text d from stories where env=$1 order by 1`, [env]),
  ]);
  // Current queue, all story dates (a state snapshot, not a date cohort).
  const queue = await q(`select e.status, count(*)::int n, min(st.published_at) oldest from events e join stories st on st.id=e.primary_story_id where e.env=$1 group by 1 order by 2 desc`, [env]);
  const formats = await q(`select coalesce((regexp_match(reason, '(priorValue|newValue|evidence[.0-9a-zA-Z]*|eventType|change|companyImpact|counterRisk|horizonSessions|materiality|directness|timing|direction|action|ticker|eventId|root)'))[1], 'field not recorded (before prompt v2)') field, count(*)::int n from decisions where env=$1 and skip_code='INVALID_OUTPUT' group by 1 order by 2 desc`, [env]);
  const code = new Map(skips.map((s) => [s.k, s.n]));
  const max = Math.max(1, f!.stories);
  const stages: [string, number | null, string, string | null][] = [
    ["Stories reviewed", f!.stories, "stories", null],
    ["Repeat stories collapsed", f!.repeats, "stories", null],
    ["Unique events", f!.events, "events", null],
    ["Events with a US-format ticker", f!.us_shape, "events", null],
    ["Waiting for analysis", f!.queued, "events", null],
    ["Analysed (scored)", f!.analysed, "decisions", "/review/ledger?tab=skipped"],
    ["Passed research", f!.qualified, "decisions", null],
    ["Risk approved", f!.approved, "decisions", "/review/ledger?tab=trades"],
    ["Orders submitted", f!.submitted, "positions", "/review/ledger?tab=trades"],
    ["Open positions", f!.open, "positions", "/review/ledger?tab=trades&status=open"],
    ["Completed trades", f!.closed, "positions", "/review/ledger?tab=trades&status=closed"],
  ];
  const accounted = f!.queued + f!.decided;
  return (
    <Shell user={user} path="/review/intelligence">
      <div className="eyebrow">Karthik · from news to trades</div>
      <h1>Intelligence</h1>
      <form className="filters" method="get">
        <label>Story date (ET)<select name="session" defaultValue={session}><option value="">All dates</option>{sessions.map((s) => <option key={s.d} value={s.d}>{s.d}</option>)}</select></label>
        <button className="btn ghost" type="submit">Apply</button>
      </form>

      <section className="block">
        <h2>Pipeline</h2>
        <p className="small muted">Stages count different things (stories, events, decisions, positions), so no conversion percentage is shown between them. Every event is either analysed or waiting: {accounted} of {f!.events} accounted for{accounted !== f!.events ? `; ${f!.events - accounted} not recorded` : ""}.</p>
        <ol className="funnel">{stages.map(([label, n, unit, href]) => (
          <li key={label}>
            <span>{href ? <Link href={href}>{label}</Link> : label}</span>
            <span className="num">{n === null ? "Not recorded" : n} <span className="unit">{unit}</span></span>
            <span className="bar-wrap"><span className="bar" style={{ display: "block", width: `${((n ?? 0) / max) * 100}%` }} /></span>
          </li>))}</ol>
      </section>

      <section className="block">
        <h2>Queue now</h2>
        <p className="small muted">Current state of every event, all story dates. Waiting events are analysed newest first; screened events never cost a model request.</p>
        <table className="records">
          <thead><tr><th>State</th><th className="n">Events</th><th>Oldest story</th></tr></thead>
          <tbody>{queue.map((x) => <tr key={x.status}><td data-label="State">{({ new: "Waiting for analysis", analysing: "Being analysed", evaluated: "Analysed", expired: "Expired before analysis (stale)", ineligible: "Ineligible (not a matching US common stock)", duplicate: "Duplicate", failed: "Technical failure (unscored)" } as Record<string, string>)[x.status] ?? x.status}</td><td data-label="Events" className="n">{x.n}</td><td data-label="Oldest">{both(x.oldest)}</td></tr>)}</tbody>
        </table>
        {formats.length > 0 && <p className="small" style={{ marginTop: 8 }}>Format failures by field: {formats.map((f) => `${f.field} ${f.n}`).join(" · ")}. Each is an unscored technical outcome, not a weak signal.</p>}
      </section>

      <div className="col-main" style={{ marginTop: 10 }}>
        <section className="block">
          <h2>Why candidates did not trade</h2>
          <ol className="funnel">{GROUPS.map(([label, codes]) => {
            const n = codes.reduce((a, c) => a + (code.get(c) ?? 0), 0);
            return <li key={label}><span>{label}</span><span className="num">{n}</span><span className="bar-wrap"><span className="bar" style={{ display: "block", width: `${(n / Math.max(1, f!.decided)) * 100}%` }} /></span></li>;
          })}
            {risk.map((r) => <li key={r.k}><span>Risk check: {stopText(r.k).toLowerCase()}</span><span className="num">{r.n}</span><span className="bar-wrap"><span className="bar" style={{ display: "block", width: `${(r.n / Math.max(1, f!.decided)) * 100}%` }} /></span></li>)}
            <li><span>Duplicate stories (not separate decisions)</span><span className="num">{f!.repeats}</span><span className="unit">stories</span></li>
          </ol>
          <p className="small" style={{ marginTop: 8 }}>Setup failures and invalid responses are unscored; they are not low-quality news. <Link href="/review/ledger?tab=skipped">Open every skipped candidate</Link>.</p>
        </section>
        <aside className="block">
          <h3>Findings from stored data</h3>
          <p className="small">{nonUs!.events} event(s) carried a non-US-format ticker; {nonUs!.calls} of them received a model call before the US-symbol filter was added on 15 Dec, 18:35 IST.</p>
          <p className="small">{code.get("MODEL_FAILURE") ?? 0} decisions are model setup failures from 15 Dec (retired model and an invalid key before the fix), recorded as unscored.</p>
        </aside>
      </div>

      <section className="block">
        <h2>Source learning</h2>
        <p className="small"><Link href="/review/learning">Explore learning history</Link></p>
        <p className="small muted">Weights track how useful a source has been for 1–3 session trades. That is different from whether its facts are accurate. Each completed trade updates its primary source once.</p>
        <table className="records">
          <thead><tr><th>Source</th><th>Kind</th><th className="n">Initial</th><th className="n">Latest</th><th className="n">Change</th><th className="n">Closed outcomes</th><th className="n">Decisions using it</th></tr></thead>
          <tbody>{sources.map((s) => {
            const ch = Number(s.latest) - Number(s.initial_weight);
            return <tr key={s.id}><td data-label="Source">{s.publisher}</td><td data-label="Kind">{s.kind}</td><td data-label="Initial" className="n">{Number(s.initial_weight).toFixed(2)}</td><td data-label="Latest" className="n">{Number(s.latest).toFixed(2)}</td><td data-label="Change" className="n">{ch === 0 ? "±0.00" : `${ch > 0 ? "+" : "−"}${Math.abs(ch).toFixed(2)}`}</td><td data-label="Outcomes" className="n">{s.reviews}</td><td data-label="Used" className="n">{s.used}</td></tr>;
          })}</tbody>
        </table>
        {sources.every((s) => Number(s.reviews) === 0) && <p className="small" style={{ marginTop: 8 }}>Learning begins after the first position closes. Last weight change: {sources[0] ? both(sources[0].created_at) : "none"} (initial priors).</p>}
      </section>
    </Shell>
  );
}
