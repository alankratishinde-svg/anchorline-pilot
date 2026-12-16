// Read-only queries shared by reviewer pages. Every query is scoped by env.
import "server-only";
import { q, one } from "../db";
import { serviceStatus, heartbeat, entryState, overall, marketPhase, PILOT_SESSIONS, type Job } from "./status";

export async function systemSnapshot(env: string, now = new Date()) {
  const [jobs, last, control, incidents] = await Promise.all([
    q<Job>(`select name, last_attempt::text, last_success::text, last_error from job_state where env=$1`, [env]),
    one(`select started_at, status from runs where env=$1 order by started_at desc limit 1`, [env]),
    one(`select entries_enabled, stop_reason from control where env=$1`, [env]),
    q<{ id: number; opened_at: string; closed_at: string | null; severity: string; kind: string; detail: string }>(`select id, opened_at, closed_at, severity, kind, detail from incidents where env=$1 order by opened_at desc limit 50`, [env]),
  ]);
  const services = serviceStatus(jobs, now);
  const hb = heartbeat(last?.started_at ? new Date(last.started_at).toISOString() : null, now);
  return {
    phase: marketPhase(now), services, heartbeat: hb, lastTick: last?.started_at ?? null,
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
