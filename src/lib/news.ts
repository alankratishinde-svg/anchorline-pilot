// News ingestion control flow, separated from I/O so it can be tested with a fake clock.
// Newest stories first; at least one bounded request per due cycle when time allows;
// the fetch timestamp moves only after a real provider request succeeded.

export type NewsState = { cursor: string | null; lastFetchAt: string | null };
export type Item = { id: number; created_at: string };
export type Outcome = "inserted" | "duplicate" | "filtered";

export const NEWS = {
  dueAfterMs: 4.5 * 60_000,
  lookbackMs: 24 * 60 * 60_000,
  overlapMs: 10 * 60_000,
  maxPages: 4,
  minStartMs: 8000,   // need this much tick time to start a request at all
  perItemMs: 6000,    // stop reading items below this, so entries and reports still run in the same tick
};

/** Backward compatible: older rows stored the cursor as a bare ISO string. */
export function parseState(raw: string | null | undefined): NewsState {
  if (!raw) return { cursor: null, lastFetchAt: null };
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === "object") return { cursor: j.cursor ?? null, lastFetchAt: j.lastFetchAt ?? null };
  } catch { /* bare ISO string */ }
  return { cursor: raw, lastFetchAt: null };
}

export function isDue(state: NewsState, now: Date): boolean {
  return !state.lastFetchAt || now.getTime() - new Date(state.lastFetchAt).getTime() >= NEWS.dueAfterMs;
}

export type IngestResult = {
  ran: boolean; reason: string; pages: number;
  inserted: number; duplicates: number; filtered: number;
  state: NewsState;
  gap: { from: string; to: string } | null; // stories in this range were not read this cycle
};

export async function ingestNews(d: {
  now: Date;
  timeLeft: () => number;
  state: NewsState;
  fetchPage: (startIso: string, token?: string) => Promise<{ items: Item[]; next: string | null }>;
  handle: (item: Item) => Promise<Outcome>;
}): Promise<IngestResult> {
  const r: IngestResult = { ran: false, reason: "", pages: 0, inserted: 0, duplicates: 0, filtered: 0, state: d.state, gap: null };
  if (!isDue(d.state, d.now)) return { ...r, reason: "not due" };
  if (d.timeLeft() < NEWS.minStartMs) return { ...r, reason: "deferred: not enough time left in this run" };

  const floor = d.now.getTime() - NEWS.lookbackMs;
  const start = new Date(Math.max(d.state.cursor ? new Date(d.state.cursor).getTime() - NEWS.overlapMs : floor, floor));
  let token: string | undefined;
  let newest: number | null = null, oldestRead: number | null = null;
  let complete = false;

  for (let page = 0; page < NEWS.maxPages; page++) {
    if (page > 0 && d.timeLeft() < NEWS.minStartMs) break;
    const res = await d.fetchPage(start.toISOString(), token); // throws on provider failure: state unchanged
    r.pages++;
    r.ran = true;
    let stoppedEarly = false;
    for (const it of res.items) {
      if (d.timeLeft() < NEWS.perItemMs) { stoppedEarly = true; break; }
      const t = new Date(it.created_at).getTime();
      if (newest === null || t > newest) newest = t;
      if (oldestRead === null || t < oldestRead) oldestRead = t;
      const o = await d.handle(it);
      if (o === "inserted") r.inserted++; else if (o === "duplicate") r.duplicates++; else r.filtered++;
    }
    if (stoppedEarly) break;
    if (!res.next) { complete = true; break; }
    token = res.next;
  }

  const prevCursor = d.state.cursor ? new Date(d.state.cursor).getTime() : null;
  const cursor = newest === null ? d.state.cursor : new Date(Math.max(newest, prevCursor ?? newest)).toISOString();
  r.state = { cursor, lastFetchAt: r.ran ? d.now.toISOString() : d.state.lastFetchAt };
  if (r.ran && !complete) r.gap = { from: start.toISOString(), to: oldestRead !== null ? new Date(oldestRead).toISOString() : d.now.toISOString() };
  r.reason = r.ran ? `fetched ${r.pages} page(s)` : "no request made";
  return r;
}
