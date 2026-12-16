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

import { addGap, recoverGap } from "@/lib/news";
describe("news gap recovery", () => {
  const now = new Date("2026-12-16T16:00:00Z");
  const base = { cursor: "2026-12-16T15:55:00.000Z", lastFetchAt: null };
  it("a gap is persisted separately from the fresh cursor", () => {
    const s = addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" });
    expect(s.cursor).toBe(base.cursor);
    expect(s.gaps).toHaveLength(1);
  });
  it("recovers a gap with a bounded range and removes it when complete", async () => {
    const calls: string[] = [];
    const st = addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" });
    const r = await recoverGap({ now, timeLeft: () => 20_000, state: st, fetchRange: async (f, t) => { calls.push(`${f}|${t}`); return { items: [{ id: 1, created_at: "2026-12-16T12:30:00Z" }], next: null }; }, handle: async () => "inserted" });
    expect(calls).toEqual(["2026-12-16T12:00:00.000Z|2026-12-16T13:00:00.000Z"]);
    expect(r.status).toBe("recovered");
    expect(r.state.gaps).toEqual([]);
    expect(r.state.cursor).toBe(base.cursor);
  });
  it("interrupted page keeps the unread remainder with a one-second overlap", async () => {
    let budget = 12_000;
    const st = addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" });
    const r = await recoverGap({ now, timeLeft: () => (budget -= 2000), state: st,
      fetchRange: async () => ({ items: [{ id: 1, created_at: "2026-12-16T12:50:00Z" }, { id: 2, created_at: "2026-12-16T12:40:00Z" }, { id: 3, created_at: "2026-12-16T12:30:00Z" }], next: "x" }), handle: async () => "inserted" });
    expect(r.status).toBe("partial");
    expect(r.state.gaps![0]).toEqual({ from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T12:40:01.000Z" });
  });
  it("valid empty response completes the gap (no results is not no request)", async () => {
    const r = await recoverGap({ now, timeLeft: () => 20_000, state: addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" }), fetchRange: async () => ({ items: [], next: null }), handle: async () => "inserted" });
    expect(r.status).toBe("recovered");
  });
  it("provider failure leaves the gap in place", async () => {
    const st = addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" });
    await expect(recoverGap({ now, timeLeft: () => 20_000, state: st, fetchRange: async () => { throw new Error("500"); }, handle: async () => "inserted" })).rejects.toThrow();
    expect(st.gaps).toHaveLength(1);
  });
  it("gaps older than 24 h are marked expired, never read", async () => {
    let called = false;
    const r = await recoverGap({ now, timeLeft: () => 20_000, state: addGap(base, { from: "2026-12-14T10:00:00.000Z", to: "2026-12-14T11:00:00.000Z" }), fetchRange: async () => { called = true; return { items: [], next: null }; }, handle: async () => "inserted" });
    expect(called).toBe(false);
    expect(r.status).toBe("expired");
    expect(r.state.expiredGaps).toBe(1);
  });
  it("duplicates on restart are not double-counted", async () => {
    const seen = new Set<number>();
    const h = async (it: { id: number }) => (seen.has(it.id) ? "duplicate" : (seen.add(it.id), "inserted")) as "inserted" | "duplicate";
    const st = addGap(base, { from: "2026-12-16T12:00:00.000Z", to: "2026-12-16T13:00:00.000Z" });
    const f = async () => ({ items: [{ id: 7, created_at: "2026-12-16T12:30:00Z" }], next: null });
    const a = await recoverGap({ now, timeLeft: () => 20_000, state: st, fetchRange: f, handle: h });
    const b = await recoverGap({ now, timeLeft: () => 20_000, state: st, fetchRange: f, handle: h });
    expect([a.inserted, b.inserted]).toEqual([1, 0]);
  });
});
