import { requireRole } from "@/lib/auth";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { one } from "@/lib/db";
import { series, activityLine } from "@/lib/portfolio";
import { Shell } from "@/components/Shell";
import { Chart } from "@/components/Chart";
import { usd, signedUsd, pct, both } from "@/lib/format";

/** Scoped to the signed-in family only. No holdings, no whole-book figures, no other families. */
export default async function Family() {
  const user = await requireRole(["family"], "/family");
  if (user.familyId === null) throw new Error("family account without family id");
  const env = appEnv();
  const alloc = await one(`select share, confirmed, effective_from from allocations where family_id=$1 and effective_from <= now() order by effective_from desc limit 1`, [user.familyId]);
  const confirmed = Boolean(alloc?.confirmed && alloc.share !== null);
  const share = confirmed ? Number(alloc!.share) : 1 / 14; // illustrative only, labelled below
  const s = await series(env);
  const last = s[s.length - 1];
  const startShare = ASSIGNMENT.startingEquity * share;
  const activity = await activityLine(env);
  return (
    <Shell user={user} path="/family">
      <div className="eyebrow">Family {String(user.familyId).padStart(2, "0")} · point of contact</div>
      <h1>Your family's share</h1>
      <p className="lede" role="status">{activity}</p>
      {!last ? <p className="lede">Monitoring started · No confirmed value yet.</p> : <>
        <div className="grid cols-3" style={{ marginTop: 10 }}>
          <div className="stat"><div className="k">Current value{confirmed ? "" : " (illustrative 1/14)"}</div><div className="v">{usd(last.equity * share)}</div><div className="s">As of {both(last.at)}</div></div>
          <div className="stat"><div className="k">Starting share</div><div className="v">{usd(startShare)}</div><div className="s">{confirmed ? `${(share * 100).toFixed(4)}% of the pilot portfolio` : "1/14 illustration"}</div></div>
          <div className="stat"><div className="k">Change</div><div className="v">{signedUsd(last.equity * share - startShare)}</div><div className="s">{pct(((last.equity - ASSIGNMENT.startingEquity) / ASSIGNMENT.startingEquity) * 100)}</div></div>
        </div>
        {!confirmed && <div className="banner" role="note" style={{ marginTop: 18 }}><strong>Allocation awaiting confirmation.</strong> These figures use an illustrative equal 1/14 share, not your family's confirmed allocation.</div>}
        <section className="block">
          <h2>Trend</h2>
          <Chart points={s.map((p) => ({ at: p.at, value: p.equity * share }))} baseline={startShare} label="Your family's share in USD" />
          <p className="small muted">How this is calculated: your share × the pilot portfolio's value at each broker check. The pilot uses pretend money at real US prices; nothing here is investment advice.</p>
        </section>
      </>}
    </Shell>
  );
}
