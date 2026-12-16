import { describe, it, expect } from "vitest";
import { runResearch, type Call, type Pre } from "@/lib/research/runner";
import { admit } from "@/lib/research/budget";

// In-memory fakes. A shared ledger stands in for the attempt table.
function harness(opts: { used: number; cap?: number; events?: number; calls?: Call[]; screen?: (id: number) => Pre; time?: () => number }) {
  const ledger: string[] = Array.from({ length: opts.used }, () => new Date().toISOString());
  const queue = Array.from({ length: opts.events ?? 4 }, (_, i) => ({ id: i + 1, state: "new" }));
  const calls = [...(opts.calls ?? [])];
  const log = { dispatched: [] as number[], decided: [] as number[], unscored: [] as string[], released: [] as string[], finalized: [] as string[], fails: new Map<number, number>() };
  const deps = {
    timeLeft: opts.time ?? (() => 20_000),
    claim: async (ex: number[]) => { const e = queue.find((x) => x.state === "new" && !ex.includes(x.id)); if (!e) return null; e.state = "claimed"; return { id: e.id }; },
    release: async (e: { id: number }, why: string) => { queue.find((x) => x.id === e.id)!.state = "new"; log.released.push(`${e.id}:${why}`); },
    screen: async (e: { id: number }) => (opts.screen ? opts.screen(e.id) : { ok: true as const }),
    markScreened: async (e: { id: number }) => { queue.find((x) => x.id === e.id)!.state = "screened"; },
    reserve: async () => {
      const a = admit(ledger, opts.cap ?? 200, new Date(), null);
      if (!a.ok) return { ok: false as const, reason: a.reason, nextAt: a.nextAt };
      ledger.push(new Date().toISOString()); return { ok: true as const, attemptId: `a${ledger.length}` };
    },
    dispatch: async (e: { id: number }) => { log.dispatched.push(e.id); return calls.shift() ?? { category: "ok" as const, output: { good: true } }; },
    finalize: async (_e: { id: number }, id: string, c: Call, v: string | null) => { log.finalized.push(`${id}:${c.category}:${v}`); },
    check: (_e: { id: number }, out: unknown) => ((out as { good?: boolean })?.good ? { kind: "valid" as const, verdict: out } : { kind: "schema_invalid" as const, error: "newValue: too big" }),
    decide: async (e: { id: number }) => { log.decided.push(e.id); queue.find((x) => x.id === e.id)!.state = "evaluated"; },
    unscored: async (e: { id: number }, code: string) => { log.unscored.push(`${e.id}:${code}`); queue.find((x) => x.id === e.id)!.state = "evaluated"; },
    techFailure: async (e: { id: number }) => { const n = (log.fails.get(e.id) ?? 0) + 1; log.fails.set(e.id, n); return n; },
  };
  return { deps, ledger, queue, log };
}

describe("research budget enforcement (Critical)", () => {
  it("199 used, four candidates → exactly one dispatch, then deferred_budget; others untouched", async () => {
    const h = harness({ used: 199 });
    const r = await runResearch(h.deps);
    expect(h.log.dispatched).toEqual([1]);
    expect(h.ledger.length).toBe(200);
    expect(r.outcome).toBe("deferred_budget");
    expect(h.queue.filter((q) => q.state === "new").length).toBe(3);
  });
  it("200 and 202 used → no dispatch, events returned to queue", async () => {
    for (const used of [200, 202]) {
      const h = harness({ used });
      const r = await runResearch(h.deps);
      expect(h.log.dispatched).toEqual([]);
      expect(r.outcome).toBe("deferred_budget");
      expect(h.queue.every((q) => q.state === "new")).toBe(true);
    }
  });
  it("two physical requests for one event (invalid then valid) → two attempts counted, one decision", async () => {
    const h = harness({ used: 0, events: 1, calls: [{ category: "ok", output: { bad: true } }, { category: "ok", output: { good: true } }] });
    const r = await runResearch(h.deps);
    expect(h.ledger.length).toBe(2);
    expect(r.attempts).toBe(2);
    expect(h.log.decided).toEqual([1]);
    expect(h.log.finalized[0]).toMatch(/invalid_output:schema_invalid/);
  });
  it("first attempt invalid with only one slot left → no retry, explicit unscored outcome", async () => {
    const h = harness({ used: 199, events: 1, calls: [{ category: "ok", output: { bad: true } }] });
    const r = await runResearch(h.deps);
    expect(h.log.dispatched).toEqual([1]);
    expect(h.log.unscored).toEqual(["1:INVALID_OUTPUT"]);
    expect(r.outcome).toBe("deferred_budget");
  });
  it("timeout consumes the slot, no blind retry, event requeued", async () => {
    const h = harness({ used: 0, events: 1, calls: [{ category: "timeout", output: null }] });
    await runResearch(h.deps);
    expect(h.log.dispatched).toEqual([1]);
    expect(h.ledger.length).toBe(1);
    expect(h.log.released[0]).toBe("1:timeout");
  });
  it("third technical failure for an event ends in MODEL_FAILURE (bounded aging)", async () => {
    const h = harness({ used: 0, events: 1, calls: [{ category: "network", output: null }, { category: "network", output: null }, { category: "network", output: null }] });
    for (let i = 0; i < 3; i++) await runResearch(h.deps);
    expect(h.log.unscored).toEqual(["1:MODEL_FAILURE"]);
    expect(h.ledger.length).toBe(3);
  });
  it("429 stops the pass as rate_limited; config error stops as failed; neither retries", async () => {
    const a = harness({ used: 0, calls: [{ category: "rate_limited", output: null }] });
    expect((await runResearch(a.deps)).outcome).toBe("rate_limited");
    expect(a.log.dispatched.length).toBe(1);
    const b = harness({ used: 0, calls: [{ category: "config_error", output: null }] });
    expect((await runResearch(b.deps)).outcome).toBe("failed");
    expect(b.log.dispatched.length).toBe(1);
    expect(b.queue.every((q) => q.state === "new")).toBe(true);
  });
  it("not enough time → deferred_time, nothing claimed or sent", async () => {
    const h = harness({ used: 0, time: () => 5000 });
    const r = await runResearch(h.deps);
    expect(r.outcome).toBe("deferred_time");
    expect(h.log.dispatched).toEqual([]);
  });
  it("screening expires/ineligible events without spending a request", async () => {
    const h = harness({ used: 0, events: 3, screen: (id) => (id === 1 ? { ok: false, status: "expired", reason: "stale" } : id === 2 ? { ok: false, status: "ineligible", reason: "ETF" } : { ok: true }) });
    const r = await runResearch(h.deps);
    expect(h.log.dispatched).toEqual([3]);
    expect(r.screened).toEqual({ expired: 1, ineligible: 1 });
  });
  it("empty queue → no_eligible_work (not a success of analysis)", async () => {
    const h = harness({ used: 0, events: 0 });
    expect((await runResearch(h.deps)).outcome).toBe("no_eligible_work");
  });
});
