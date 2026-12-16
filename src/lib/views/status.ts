// Read-only system status using the engine's scheduling semantics (engine.ts tick()):
// reconcile/exits/inbox/reports run every tick; news/research/entries run only from
// open − 120 min to close. Pure, so it can be tested without the engine's side effects.
import { etToUtc, type Session } from "../calendar";

// Pilot sessions as returned by the broker calendar at preflight (15 Dec 2026, 18:23 IST).
export const PILOT_SESSIONS: Session[] = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({ date, open: "09:30", close: "16:00" }));

const MIN = 60_000;
export type Job = { name: string; last_attempt: string | null; last_success: string | null; last_error: string | null };
export type Health = "operational" | "standby" | "degraded" | "unknown";
export type ServiceStatus = { key: string; label: string; health: Health; text: string; impact: string | null; lastAttempt: string | null; lastSuccess: string | null; diagnostic: string | null };

export function marketPhase(now: Date, sessions = PILOT_SESSIONS) {
  for (const s of sessions) {
    const open = etToUtc(s.date, s.open), close = etToUtc(s.date, s.close);
    const window = new Date(open.getTime() - 120 * MIN);
    if (now >= open && now < close) return { phase: "open" as const, label: "Market open", session: s.date, open, close, window };
    if (now >= window && now < open) return { phase: "preopen" as const, label: "Pre-open checks", session: s.date, open, close, window };
  }
  const next = sessions.find((s) => etToUtc(s.date, s.open) > now);
  if (!next) return { phase: "ended" as const, label: "Pilot ended", session: null, open: null, close: null, window: null };
  const open = etToUtc(next.date, next.open);
  return { phase: "closed" as const, label: "Market closed", session: next.date, open, close: etToUtc(next.date, next.close), window: new Date(open.getTime() - 120 * MIN) };
}

const IMPACT: Record<string, string> = {
  reconcile: "Broker positions and cash may be out of date; new entries are blocked.",
  exits: "Mandatory exits may be delayed.",
  inbox: "Emailed instructions may not be read; new entries are blocked until the inbox is checked.",
  news: "New stories are not being collected.",
  research: "New stories are not being evaluated; no new entries.",
  entries: "New entries are not being placed.",
  reports: "The pre-open report may be late.",
};
const LABEL: Record<string, string> = { reconcile: "Broker reconciliation", exits: "Mandatory exits", inbox: "Policy mailbox", news: "News feed", research: "Research model", entries: "Entry engine", reports: "Reports" };
const WINDOWED = new Set(["news", "research", "entries"]);
const CADENCE_MIN: Record<string, number> = { reconcile: 3, exits: 3, inbox: 3, reports: 3, news: 15, research: 15, entries: 15 };

export function serviceStatus(jobs: Job[], now: Date, sessions = PILOT_SESSIONS): ServiceStatus[] {
  const m = marketPhase(now, sessions);
  const inWindow = m.phase === "open" || m.phase === "preopen";
  return Object.keys(LABEL).map((key) => {
    const j = jobs.find((x) => x.name === key);
    const base = { key, label: LABEL[key], lastAttempt: j?.last_attempt ?? null, lastSuccess: j?.last_success ?? null, diagnostic: j?.last_error ?? null };
    if (!j) return { ...base, health: "unknown" as Health, text: "Not recorded yet", impact: null };
    const failing = Boolean(j.last_error) && (!j.last_success || (j.last_attempt && new Date(j.last_attempt) >= new Date(j.last_success)));
    if (WINDOWED.has(key) && !inWindow) {
      if (failing) return { ...base, health: "degraded" as Health, text: "Last run failed; scheduled standby until the next window", impact: IMPACT[key] };
      return { ...base, health: "standby" as Health, text: m.window ? `Scheduled standby · next check from ${m.window.toISOString()}` : "Pilot ended", impact: null };
    }
    if (failing) return { ...base, health: "degraded" as Health, text: "Last run failed", impact: IMPACT[key] };
    const age = j.last_success ? (now.getTime() - new Date(j.last_success).getTime()) / MIN : Infinity;
    if (age > CADENCE_MIN[key]) return { ...base, health: "degraded" as Health, text: `Behind schedule · last success ${Math.round(age)} min ago`, impact: IMPACT[key] };
    return { ...base, health: "operational" as Health, text: "Current", impact: null };
  });
}

export function heartbeat(lastTick: string | null, now: Date) {
  if (!lastTick) return { ok: false, text: "No scheduler run recorded" };
  const age = (now.getTime() - new Date(lastTick).getTime()) / MIN;
  return age <= 3 ? { ok: true, text: "Scheduler ran within the last 3 minutes" } : { ok: false, text: `No scheduler run for ${Math.round(age)} minutes` };
}

/** Entry permission is the control flag; readiness is whether research can feed it right now. */
export function entryState(control: { entries_enabled: boolean; stop_reason: string | null } | null, services: ServiceStatus[]) {
  if (!control) return "Entry control not recorded";
  if (control.stop_reason) return `Entries stopped · ${control.stop_reason}`;
  if (!control.entries_enabled) return "Entries disabled by control";
  const research = services.find((s) => s.key === "research");
  if (research?.health === "degraded" && research.text.startsWith("Research deferred")) return "Entries enabled · Research deferred (rolling limit)";
  if (research?.health === "degraded") return "Entries enabled · Research unavailable";
  return "Entries enabled";
}

export function overall(services: ServiceStatus[], hb: { ok: boolean }): { health: Health; label: string } {
  if (!hb.ok) return { health: "degraded", label: "Degraded · scheduler not running" };
  const bad = services.filter((s) => s.health === "degraded");
  if (bad.length) return { health: "degraded", label: `Degraded · ${bad.map((b) => b.label).join(", ")}` };
  if (services.some((s) => s.health === "standby")) return { health: "standby", label: "Operational · scheduled standby for market work" };
  return { health: "operational", label: "Operational" };
}
