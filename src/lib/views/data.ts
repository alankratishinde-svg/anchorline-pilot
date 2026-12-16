// Read-only queries shared by reviewer pages. Every query is scoped by env.
import "server-only";
import { q, one } from "../db";
import { serviceStatus, heartbeat, entryState, overall, marketPhase, PILOT_SESSIONS, type Job } from "./status";
import { budgetStatus } from "../research/gateway";

export async function systemSnapshot(env: string, now = new Date()) {
  const [jobs, last, control, incidents] = await Promise.all([
    q<Job>(`select name, last_attempt::text, last_success::text, last_error from job_state where env=$1`, [env]),
    one(`select started_at, status from runs where env=$1 order by started_at desc limit 1`, [env]),
    one(`select entries_enabled, stop_reason from control where env=$1`, [env]),
    q<{ id: number; opened_at: string; closed_at: string | null; severity: string; kind: string; detail: string }>(`select id, opened_at, closed_at, severity, kind, detail from incidents where env=$1 order by opened_at desc limit 50`, [env]),
  ]);
  let services = serviceStatus(jobs, now);
  // Research has its own typed outcome (research_state) and budget; a deferral is never "healthy".
  const newsRow = await one(`select cursor from job_state where env=$1 and name='news'`, [env]);
  const news = newsRow?.cursor ? (() => { try { return JSON.parse(newsRow.cursor) as { gaps?: { from: string; to: string }[]; expiredGaps?: number; recoveredGaps?: number }; } catch { return null; } })() : null;
  const rstate = await (async () => {
    const row = await one(`select cursor from job_state where env=$1 and name='research_state'`, [env]);
    return row?.cursor ? JSON.parse(row.cursor) as { lastOutcome?: string; lastOutcomeAt?: string; lastValidAt?: string; nextAt?: string | null; note?: string } : null;
  })();
  const budget = await budgetStatus(env).catch(() => null);
  services = services.filter((x) => x.key !== "research_state").map((x) => {
    if (x.key !== "research") return x;
    if (budget && !budget.admission.ok) {
      const next = budget.admission.nextAt;
      return { ...x, health: "degraded" as const, text: budget.admission.reason === "rate_limited" ? `Research deferred · provider cooling down until ${next}` : `Research deferred · Rolling limit reached (${budget.used}/${budget.cap}); next request possible from ${next}`, impact: "New stories wait in the queue; exits, reconciliation and reports continue." };
    }
    if (rstate?.lastOutcome === "deferred_time") return { ...x, text: `${x.text} · last pass deferred for time` };
    const recent = rstate?.lastOutcomeAt && now.getTime() - new Date(rstate.lastOutcomeAt).getTime() < 15 * 60_000;
    if (recent && rstate?.lastOutcome === "no_eligible_work") return { ...x, health: "operational" as const, text: "No events waiting for analysis", impact: null };
    return x;
  });
  const hb = heartbeat(last?.started_at ? new Date(last.started_at).toISOString() : null, now);
  return {
    phase: marketPhase(now), services, heartbeat: hb, lastTick: last?.started_at ?? null, research: rstate, budget, news,
    entry: entryState(control as { entries_enabled: boolean; stop_reason: string | null } | null, services),
    overall: overall(services, hb),
    incidents: incidents.map((i) => {
      // A later success of the related job is shown beside an open incident; it never closes it.
      const job = ({ AUTH: "reconcile", MODEL_AUTH: "research", MODEL_QUOTA: "research", MODEL_RATE_LIMIT: "research", REPORT_FAILED: "reports", REPORT_BLOCKED: "reports", UIDVALIDITY_CHANGED: "inbox" } as Record<string, string>)[i.kind];
      const svc = services.find((s) => s.key === job);
      const recoveredAt = svc?.lastSuccess && new Date(svc.lastSuccess) > new Date(i.opened_at) ? svc.lastSuccess : null;
      return { ...i, recoveredAt };
    }),
  };
}

export async function sessionsReport(env: string, now = new Date()) {
  const runs = await q(`select session_date::text d, count(*)::int n, min(started_at) first from runs where env=$1 and session_date is not null group by 1`, [env]);
  const reps = await q(`select id, session_date::text d, type, status, late, created_at from reports where env=$1 order by created_at`, [env]);
  return PILOT_SESSIONS.map((s) => {
    const r = runs.find((x) => x.d === s.date);
    const pre = reps.find((x) => x.d === s.date && x.type === "preopen");
    const closeAt = new Date(`${s.date}T21:00:00Z`);
    const openAt = new Date(`${s.date}T14:30:00Z`);
    const state = now > closeAt ? (r ? "Recorded" : "Missed") : now >= new Date(openAt.getTime() - 120 * 60000) ? "Current" : "Upcoming";
    return { date: s.date, state, runs: r?.n ?? 0, firstRun: r?.first ?? null, report: pre ? { id: pre.id, status: pre.status, late: pre.late } : null };
  });
}

export const isActive = (s: string) => marketPhase(new Date()).session === s;
