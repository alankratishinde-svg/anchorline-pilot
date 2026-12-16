import { describe, it, expect } from "vitest";
import { ingestNews, isDue, parseState, NEWS, type NewsState, type Item } from "@/lib/news";

const T0 = new Date("2026-12-16T13:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const item = (id: number, minutesAgo: number, base = T0): Item => ({ id, created_at: new Date(base.getTime() - minutesAgo * 60_000).toISOString() });

function provider(pages: Item[][]) {
  const calls: { start: string; token?: string }[] = [];
  return {
    calls,
    fetchPage: async (start: string, token?: string) => {
      calls.push({ start, token });
      const i = token ? Number(token) : 0;
      return { items: pages[i] ?? [], next: i + 1 < pages.length ? String(i + 1) : null };
    },
  };
}
const seen = new Set<number>();
const handle = async (it: Item) => (seen.has(it.id) ? "duplicate" : (seen.add(it.id), "inserted")) as "inserted" | "duplicate";
const plenty = () => 20_000;

describe("news ingestion schedule (Critical)", () => {
  it("consecutive one-minute runs: fetch, then not due ×4, then due at 5 min; not-due never moves the fetch time", async () => {
    let state: NewsState = { cursor: null, lastFetchAt: null };
    const p = provider([[item(1, 1)]]);
    const log: string[] = [];
    for (let m = 0; m <= 5; m++) {
      const r = await ingestNews({ now: at(m), timeLeft: plenty, state, fetchPage: p.fetchPage, handle });
      log.push(r.ran ? "fetch" : r.reason);
      state = r.state;
    }
    expect(log).toEqual(["fetch", "not due", "not due", "not due", "not due", "fetch"]);
    expect(state.lastFetchAt).toBe(at(5).toISOString());
    expect(p.calls.length).toBe(2);
  });

  it("insufficient time: no request, state untouched, reported as deferred", async () => {
    const state = { cursor: "2026-12-16T12:00:00.000Z", lastFetchAt: null };
    const p = provider([[item(2, 1)]]);
    const r = await ingestNews({ now: T0, timeLeft: () => NEWS.minStartMs - 1, state, fetchPage: p.fetchPage, handle });
    expect(r.ran).toBe(false);
    expect(r.reason).toMatch(/deferred/);
    expect(r.state).toEqual(state);
    expect(p.calls.length).toBe(0);
  });

  it("successful fetch with zero new articles still counts as a fetch", async () => {
    const p = provider([[]]);
    const r = await ingestNews({ now: T0, timeLeft: plenty, state: { cursor: null, lastFetchAt: null }, fetchPage: p.fetchPage, handle });
    expect(r.ran).toBe(true);
    expect(r.inserted).toBe(0);
    expect(r.state.lastFetchAt).toBe(T0.toISOString());
    expect(r.gap).toBeNull();
  });

  it("failed provider request throws and leaves the fetch time unchanged", async () => {
    const state = { cursor: null, lastFetchAt: "2026-12-16T12:50:00.000Z" };
    await expect(ingestNews({ now: T0, timeLeft: plenty, state, fetchPage: async () => { throw new Error("http 500"); }, handle })).rejects.toThrow("http 500");
    expect(isDue(state, T0)).toBe(true); // still due next minute
  });

  it("duplicates are counted, not re-inserted", async () => {
    seen.clear();
    const p = provider([[item(10, 1), item(11, 2), item(10, 1)]]);
    const r = await ingestNews({ now: T0, timeLeft: plenty, state: { cursor: null, lastFetchAt: null }, fetchPage: p.fetchPage, handle });
    expect([r.inserted, r.duplicates]).toEqual([2, 1]);
  });

  it("pagination cap: the unread range is reported as a gap, never silently dropped", async () => {
    seen.clear();
    const pages = Array.from({ length: 6 }, (_, i) => [item(100 + i, i * 10 + 1)]);
    const p = provider(pages);
    const r = await ingestNews({ now: T0, timeLeft: plenty, state: { cursor: null, lastFetchAt: null }, fetchPage: p.fetchPage, handle });
    expect(r.pages).toBe(NEWS.maxPages);
    expect(r.gap).not.toBeNull();
    expect(r.gap!.to).toBe(item(0, 31).created_at); // oldest story actually read
  });

  it("time running out mid-page stops cleanly with a gap and keeps the newest cursor", async () => {
    seen.clear();
    let budget = 12000;
    const p = provider([[item(200, 1), item(201, 2), item(202, 3)]]);
    const r = await ingestNews({ now: T0, timeLeft: () => (budget -= 2000), state: { cursor: null, lastFetchAt: null }, fetchPage: p.fetchPage, handle });
    expect(r.ran).toBe(true);
    expect(r.inserted).toBeGreaterThan(0);
    expect(r.gap).not.toBeNull();
    expect(r.state.cursor).toBe(item(0, 1).created_at);
  });

  it("start is the later of cursor − 10 min and now − 24 h", async () => {
    const p = provider([[]]);
    await ingestNews({ now: T0, timeLeft: plenty, state: { cursor: "2026-12-14T14:02:47.000Z", lastFetchAt: null }, fetchPage: p.fetchPage, handle });
    expect(p.calls[0].start).toBe(new Date(T0.getTime() - NEWS.lookbackMs).toISOString());
  });

  it("legacy bare-ISO cursor is read", () => {
    expect(parseState("2026-12-14T14:02:47.000Z")).toEqual({ cursor: "2026-12-14T14:02:47.000Z", lastFetchAt: null });
  });
});
