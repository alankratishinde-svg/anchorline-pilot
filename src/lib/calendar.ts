// Exchange calendar math. Pure. Sessions come from Alpaca /v2/calendar
// (date, open "HH:MM", close "HH:MM" in America/New_York), so early closes
// and holidays are whatever the broker says, never hard-coded.

export type Session = { date: string; open: string; close: string };
export type SessionTimes = { date: string; openAt: Date; closeAt: Date };

const MIN = 60_000;

/** Offset of America/New_York from UTC at a given instant, in minutes (e.g. -300). */
function nyOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return Math.round((asUtc - at.getTime()) / MIN);
}

export function etToUtc(date: string, hhmm: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const off = nyOffsetMinutes(guess);
  const first = new Date(guess.getTime() - off * MIN);
  const off2 = nyOffsetMinutes(first);
  return off2 === off ? first : new Date(guess.getTime() - off2 * MIN);
}

export function times(s: Session): SessionTimes {
  return { date: s.date, openAt: etToUtc(s.date, s.open), closeAt: etToUtc(s.date, s.close) };
}

export function fmt(at: Date, tz: "America/New_York" | "Asia/Kolkata"): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(at) + (tz === "America/New_York" ? " ET" : " IST");
}

export function etDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at);
}

export function pilotSessions(all: Session[], start: string, end: string): Session[] {
  return all.filter((s) => s.date >= start && s.date <= end).sort((a, b) => a.date.localeCompare(b.date));
}

/** Session containing `at` (open..close), else null. */
export function currentSession(sessions: Session[], at: Date): SessionTimes | null {
  for (const s of sessions) {
    const t = times(s);
    if (at >= t.openAt && at < t.closeAt) return t;
  }
  return null;
}

/** Next session whose open is after `at` (or the current one if not yet open). */
export function nextSession(sessions: Session[], at: Date): SessionTimes | null {
  for (const s of sessions) {
    const t = times(s);
    if (t.openAt > at) return t;
  }
  return null;
}

/**
 * Exit deadline: first-fill session is day 1. Deadline is close of day N where
 * N = min(3, maxHoldSessions), capped at the final pilot session close.
 */
export function exitDeadline(sessions: Session[], firstFillSession: string, maxHoldSessions: number): Date {
  const i = sessions.findIndex((s) => s.date === firstFillSession);
  if (i < 0) throw new Error(`session ${firstFillSession} not in calendar`);
  const n = Math.max(1, Math.min(3, maxHoldSessions));
  const idx = Math.min(i + n - 1, sessions.length - 1);
  return times(sessions[idx]).closeAt;
}

export const SCHEDULE = {
  reportCutoffMin: -35,
  reportDispatchMin: -30,
  reportVerifyMin: -15,
  entryStartMin: 5,         // after open
  entryEndMin: -90,         // before close
  liquidationStartMin: -60, // before deadline close
  escalateMin: [-30, -10],
  closeReconcileMin: 10,
  staleRemainderMin: 5,
};

/** Whether new entries are allowed at `at` for the given session (time window only). */
export function inEntryWindow(sessions: Session[], at: Date, finalDate: string, narrower: { start: string; end: string } | null): { ok: boolean; why?: string } {
  const s = currentSession(sessions, at);
  if (!s) return { ok: false, why: "MARKET_CLOSED" };
  const start = new Date(s.openAt.getTime() + SCHEDULE.entryStartMin * MIN);
  let end = new Date(s.closeAt.getTime() + SCHEDULE.entryEndMin * MIN);
  if (s.date === finalDate) {
    const noon = etToUtc(s.date, "12:00");
    if (noon < end) end = noon;
  }
  if (narrower) {
    const ns = etToUtc(s.date, narrower.start), ne = etToUtc(s.date, narrower.end);
    if (ns > start) start.setTime(ns.getTime());
    if (ne < end) end = ne;
  }
  if (at < start) return { ok: false, why: "BEFORE_ENTRY_WINDOW" };
  if (at >= end) return { ok: false, why: s.date === finalDate ? "FINAL_DAY_AFTER_MIDDAY" : "AFTER_ENTRY_WINDOW" };
  return { ok: true };
}

/** Remaining sessions (including current if open) that can hold a new position. */
export function sessionsRemaining(sessions: Session[], at: Date): number {
  return sessions.filter((s) => times(s).closeAt > at).length;
}
