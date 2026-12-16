import { requireRole } from "@/lib/auth";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { one } from "@/lib/db";
import { series } from "@/lib/portfolio";
import { PrintButton } from "@/components/PrintButton";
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
  // Full precision until display; only family-scoped values leave the server.
  const value = last ? last.equity * share : 0;
  const changeUsd = value - startShare;
  const changePct = startShare ? (changeUsd / startShare) * 100 : 0;
  return (
    <Shell user={user} path="/family">
      <div className="eyebrow">Family {String(user.familyId).padStart(2, "0")} · point of contact</div>
      <h1>Your family's share</h1>
      {!confirmed && <div className="banner" role="note"><strong>Illustration: allocation awaiting confirmation.</strong> These figures use an equal 1/14 share of the pilot portfolio. They are not your family's confirmed allocation.</div>}
      {!last ? <p className="lede">Monitoring started · No confirmed value yet.</p> : <>
        <div className="stat" style={{ marginTop: 14 }}>
          <div className="k">Current value of your share{confirmed ? "" : " (illustrative)"}</div>
          <div className="lede-figure">{usd(value)}</div>
          <div className="s num"><span className={`flag ${changeUsd > 0 ? "" : changeUsd < 0 ? "down" : "flat"}`}>{signedUsd(changeUsd)} ({pct(changePct)})</span> since the start · as of {both(last.at)}</div>
        </div>
        <div className="kv-row" style={{ marginTop: 14 }}><span>Starting share</span><span>{usd(startShare)}</span></div>
        <div className="kv-row"><span>Share of the pilot portfolio</span><span>{confirmed ? `${(share * 100).toFixed(4)}%` : "1/14 (illustration)"}</span></div>
        <section className="block">
          <h2>Trend</h2>
          <Chart points={s.map((p) => ({ at: p.at, value: p.equity * share }))} baseline={startShare} label="Your family's share in USD" />
          <h3 style={{ marginTop: 16 }}>How this is calculated</h3>
          <p className="small">Your share × the pilot portfolio's broker value at each check, kept at full precision and rounded once to cents for display, so a cent may differ from multiplying the rounded figures yourself. The pilot uses pretend money at real US prices; nothing here is investment advice.</p>
          <p className="no-print"><PrintButton label="Print or save as PDF" /></p>
        </section>
      </>}
    </Shell>
  );
}
