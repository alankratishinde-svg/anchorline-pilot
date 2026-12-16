// One scheduler tick. Priority: reconcile → exits → policy inbox → news → research → entries → reports.
// Every step is bounded, checkpointed in job_state, and never holds a DB
// transaction across a network call.
import "server-only";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { q, one, row, tx } from "./db";
type FillRow = { side: string; qty: string; price: string; transacted_at: Date };
import { appEnv, ASSIGNMENT, has, settings, externalWritesAllowed } from "./config";
import { broker, BrokerError, TERMINAL, type Order, type NewsItem } from "./alpaca";
import { ingestNews, parseState, addGap, recoverGap, type Item } from "./news";
import { type Session, times, currentSession, nextSession, exitDeadline, inEntryWindow, sessionsRemaining, etDate, SCHEDULE, pilotSessions } from "./calendar";
import { DEFAULT_RULES, sizeEntry, realized, type Rules } from "./risk";
import { parseInstruction, applyChanges, entryBlockedBy } from "./policy";
import { verifySender } from "./mailauth";
import { canonicalUrl, sha, sameEvent, freshness, issuerMatches } from "./research/dedupe";
import { validateMemo, Memo, type ResearchInput } from "./research/validate";
import { SYSTEM_PROMPT, type ModelCall } from "./research/gemini";
import { reserve, finalize, dispatch, markStaleUnknown, budgetStatus } from "./research/gateway";
import { runResearch } from "./research/runner";
import { updatedWeight, reward } from "./learning";
import { fetchInbox, send, inSent } from "./mail/gmail";
import { buildReport } from "./report";

const MIN = 60_000;
type Ctx = { env: string; now: Date; deadline: number; runId: number; sessions: Session[]; pilot: Session[]; account: string | null; steps: { step: string; ok: boolean; note: string }[] };

const left = (c: Ctx) => c.deadline - Date.now();

async function incident(env: string, severity: string, kind: string, detail: string, key?: string) {
  await q(`insert into incidents(env,severity,kind,detail,dedupe_key) values($1,$2,$3,$4,$5) on conflict (env,dedupe_key) do nothing`, [env, severity, kind, detail.slice(0, 500), key ?? null]);
}

async function job(c: Ctx, name: string, fn: () => Promise<string | { note: string; ran: boolean }>) {
  if (left(c) < 2500) { c.steps.push({ step: name, ok: true, note: "deferred: tick budget" }); return; }
  await q(`insert into job_state(env,name,last_attempt,attempts) values($1,$2,now(),1) on conflict(env,name) do update set last_attempt=now(), attempts=job_state.attempts+1`, [c.env, name]);
  try {
    const out = await fn();
    const { note, ran } = typeof out === "string" ? { note: out, ran: true } : out;
    // A skipped, deferred or not-due step must never reset the success timestamp.
    if (ran) await q(`update job_state set last_success=now(), last_error=null, attempts=0 where env=$1 and name=$2`, [c.env, name]);
    c.steps.push({ step: name, ok: true, note });
  } catch (e) {
    const msg = e instanceof BrokerError ? `${e.kind}: ${e.message}` : `${(e as Error).message}${(e as { responseText?: string }).responseText ? `: ${(e as { responseText?: string }).responseText}` : ""}`; // IMAP errors carry the server's reason in responseText
    await q(`update job_state set last_error=$3 where env=$1 and name=$2`, [c.env, name, msg.slice(0, 300)]);
    c.steps.push({ step: name, ok: false, note: msg.slice(0, 200) });
    if (e instanceof BrokerError && e.kind === "auth") await incident(c.env, "critical", "AUTH", `${name}: broker authentication failed`, `auth-${name}-${etDate(c.now)}`);
  }
}

export async function currentPolicy(env: string): Promise<{ id: number | null; version: number; rules: Rules }> {
  const p = await one(`select id, version, rules from policies where env=$1 and status='active' order by version desc limit 1`, [env]);
  return p ? { id: Number(p.id), version: p.version, rules: { ...DEFAULT_RULES, ...p.rules } } : { id: null, version: 0, rules: DEFAULT_RULES };
}

async function fresh(env: string, name: string, maxAgeMin: number): Promise<boolean> {
  const r = await one(`select last_success from job_state where env=$1 and name=$2`, [env, name]);
  return Boolean(r?.last_success && Date.now() - new Date(r.last_success).getTime() < maxAgeMin * MIN);
}

// ---------------------------------------------------------------------------
// Reconcile: broker is the truth for orders, fills, positions and cash.
async function reconcile(c: Ctx): Promise<string> {
  const acct = await broker.account();
  const ctl = await one(`select account_fingerprint from control where env=$1`, [c.env]);
  if (ctl?.account_fingerprint && ctl.account_fingerprint !== acct.account_number) {
    await q(`update control set entries_enabled=false, stop_reason='ACCOUNT_MISMATCH' where env=$1`, [c.env]);
    await incident(c.env, "critical", "ACCOUNT_MISMATCH", "broker account differs from pinned fingerprint", "acct-mismatch");
    throw new Error("account mismatch");
  }
  if (!ctl?.account_fingerprint) await q(`update control set account_fingerprint=$2 where env=$1`, [c.env, acct.account_number]);
  c.account = acct.account_number;
  if (Number(acct.cash) <= 0) {
    await q(`update control set entries_enabled=false, stop_reason=coalesce(stop_reason,'NONPOSITIVE_CASH') where env=$1`, [c.env]);
    await incident(c.env, "critical", "NONPOSITIVE_CASH", `cash ${acct.cash}`, `cash-${etDate(c.now)}`);
  }

  const since = new Date(`${ASSIGNMENT.pilotStart}T00:00:00Z`).toISOString();
  const orders = await broker.orders(since);
  let unknown = 0;
  for (const o of orders) {
    const intent = await one(`select id from intents where client_order_id=$1`, [o.client_order_id]);
    if (!intent) unknown++;
    const prev = await one(`select status from broker_orders where id=$1`, [o.id]);
    await q(`insert into broker_orders(id,env,intent_id,client_order_id,symbol,side,qty,filled_qty,filled_avg_price,status,limit_price,submitted_at,updated_at,raw)
             values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             on conflict(id) do update set filled_qty=$8, filled_avg_price=$9, status=$10, updated_at=$13, raw=$14`,
      [o.id, c.env, intent?.id ?? null, o.client_order_id, o.symbol, o.side, o.qty, o.filled_qty, o.filled_avg_price, o.status, o.limit_price, o.submitted_at, o.updated_at, o]);
    if (prev?.status !== o.status) await q(`insert into order_events(order_id,status,raw) values($1,$2,$3)`, [o.id, o.status, { filled_qty: o.filled_qty, updated_at: o.updated_at }]);
    if (intent) await q(`update intents set status=$2 where id=$1 and status<>'invalidated'`, [intent.id, TERMINAL.has(o.status) ? "terminal" : "working"]);
  }
  if (unknown) await incident(c.env, "high", "UNKNOWN_ORDER", `${unknown} broker order(s) not created by this system; entries blocked`, `unknown-orders-${unknown}`);

  // Fills (paginated, overlapping cursor; unique execution id makes re-import idempotent).
  let pageToken: string | undefined; let imported = 0;
  for (let i = 0; i < 5; i++) {
    const page = await broker.fills(since, pageToken);
    for (const f of page) {
      const bo = await one(`select i.cycle_id from broker_orders b left join intents i on i.id=b.intent_id where b.id=$1`, [f.order_id]);
      const r = await q(`insert into fills(id,env,order_id,cycle_id,symbol,side,qty,price,transacted_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(id) do nothing returning id`,
        [f.id, c.env, f.order_id, bo?.cycle_id ?? null, f.symbol, f.side, f.qty, f.price, f.transaction_time]);
      imported += r.length;
    }
    if (page.length < 100) break;
    pageToken = page[page.length - 1].id;
  }

  // Cycle state from our own fills.
  const cycles = await q(`select * from cycles where env=$1 and state in ('pending','open','exiting')`, [c.env]);
  const policy = await currentPolicy(c.env);
  for (const cy of cycles) {
    const fs = await q<FillRow>(`select side, qty::text, price::text, transacted_at from fills where cycle_id=$1 order by transacted_at`, [cy.id]);
    const working = await row(`select count(*)::int n from broker_orders b join intents i on i.id=b.intent_id where i.cycle_id=$1 and b.status not in ('filled','canceled','expired','rejected','replaced')`, [cy.id]);
    const pendingIntent = await row(`select count(*)::int n from intents where cycle_id=$1 and status in ('approved','submitted','unknown')`, [cy.id]);
    const r = realized(fs);
    if (fs.length && !cy.first_fill_at) {
      const first = new Date(fs[0].transacted_at);
      const sess = etDate(first);
      const dl = exitDeadline(c.pilot, sess, policy.rules.maxHoldSessions);
      await q(`update cycles set first_fill_at=$2, first_fill_session=$3, deadline_at=$4, state='open' where id=$1`, [cy.id, first, sess, dl]);
    }
    if (r.flat && working.n === 0 && pendingIntent.n === 0) {
      await closeCycle(c, Number(cy.id), r.pnl!);
    } else if (!fs.length && working.n === 0 && pendingIntent.n === 0 && cy.state === "pending") {
      await q(`update cycles set state='void' where id=$1`, [cy.id]); // zero fills never count
    }
  }

  // Positions without a cycle => unexplained exposure.
  const positions = await broker.positions();
  for (const p of positions) {
    const own = await one(`select 1 from cycles where env=$1 and symbol=$2 and state in ('open','exiting','pending')`, [c.env, p.symbol]);
    if (!own) await incident(c.env, "high", "UNEXPLAINED_POSITION", `${p.symbol} ${p.qty} shares not linked to a cycle; entries blocked`, `pos-${p.symbol}`);
  }

  const last = await one(`select observed_at from snapshots where env=$1 order by observed_at desc limit 1`, [c.env]);
  if (!last || Date.now() - new Date(last.observed_at).getTime() > 5 * MIN) {
    await q(`insert into snapshots(env,account,equity,cash,long_value,positions) values($1,$2,$3,$4,$5,$6)`,
      [c.env, acct.account_number, acct.equity, acct.cash, acct.long_market_value, JSON.stringify(positions.map((p) => ({ symbol: p.symbol, qty: p.qty, value: p.market_value, price: p.current_price })))]);
  }
  return `orders ${orders.length}, new fills ${imported}, unknown ${unknown}, positions ${positions.length}`;
}

async function closeCycle(c: Ctx, cycleId: number, pnl: string) {
  await tx(async (db) => {
    const cy = (await db.query(`update cycles set state='closed', closed_at=now(), realized_pnl=$2 where id=$1 and state<>'closed' returning *`, [cycleId, pnl])).rows[0];
    if (!cy) return; // closed exactly once
    const d = (await db.query(`select d.source_version_id, s.source_id from decisions d join events e on e.id=d.event_id join stories s on s.id=e.primary_story_id where d.id=$1`, [cy.decision_id])).rows[0];
    const sv = (await db.query(`select * from source_versions where source_id=$1 order by id desc limit 1 for update`, [d.source_id])).rows[0];
    const src = (await db.query(`select initial_weight from sources where id=$1`, [d.source_id])).rows[0];
    const prior = (await db.query(`select reward from source_reviews where source_id=$1`, [d.source_id])).rows.map((x) => Number(x.reward));
    const rw = reward(Number(pnl));
    const w = updatedWeight(Number(src.initial_weight), prior, rw);
    const nv = (await db.query(`insert into source_versions(source_id,weight,n,prior_version,cycle_id,note) values($1,$2,$3,$4,$5,$6) returning id`,
      [d.source_id, w, prior.length + 1, sv.id, cycleId, `cycle ${cycleId} net ${pnl}`])).rows[0];
    const confounders = [cy.exit_cause === "deadline" ? "forced exit at deadline" : null, prior.length + 1 < 5 ? "tiny sample" : null].filter(Boolean).join("; ");
    await db.query(`insert into source_reviews(cycle_id,source_id,prior_weight,new_weight,n_after,reward,net_pnl,exit_cause,confounders) values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [cycleId, d.source_id, sv.weight, w, prior.length + 1, rw, pnl, cy.exit_cause, confounders || null]);
    void nv;
  });
}

// ---------------------------------------------------------------------------
// Exits: never wait on news or the model.
async function exits(c: Ctx): Promise<string> {
  const s = currentSession(c.sessions, c.now);
  if (!s) return "market closed";
  const policy = await currentPolicy(c.env);
  const open = await q(`select * from cycles where env=$1 and state in ('open','exiting')`, [c.env]);
  let acted = 0;
  for (const cy of open) {
    // deadline may have tightened by policy
    const dl = exitDeadline(c.pilot, cy.first_fill_session instanceof Date ? cy.first_fill_session.toISOString().slice(0, 10) : cy.first_fill_session, policy.rules.maxHoldSessions);
    if (new Date(cy.deadline_at).getTime() !== dl.getTime()) await q(`update cycles set deadline_at=$2 where id=$1`, [cy.id, dl]);
    const due = c.now.getTime() >= dl.getTime() + SCHEDULE.liquidationStartMin * MIN;
    if (!due) continue;
    // cancel remaining buys
    const buys = await q(`select b.id from broker_orders b join intents i on i.id=b.intent_id where i.cycle_id=$1 and b.side='buy' and b.status not in ('filled','canceled','expired','rejected','replaced')`, [cy.id]);
    for (const b of buys) await broker.cancel(b.id).catch(() => {});
    if (buys.length) continue; // reconcile late fills next tick before selling
    const fs = await q<FillRow>(`select side, qty::text, price::text from fills where cycle_id=$1`, [cy.id]);
    const held = new Decimal(realized(fs).held);
    const pendingSell = await row(`select coalesce(sum(i.qty),0)::int n from intents i left join broker_orders b on b.intent_id=i.id where i.cycle_id=$1 and i.side='sell' and (b.id is null and i.status in ('approved','submitted','unknown') or b.status not in ('filled','canceled','expired','rejected','replaced'))`, [cy.id]);
    const qty = held.sub(pendingSell.n).floor().toNumber();
    if (qty <= 0) continue;
    const att = await row(`select coalesce(max(attempt),0)+1 a from intents where cycle_id=$1 and leg='exit'`, [cy.id]);
    const cid = `al-${c.env.slice(0, 4)}-${(c.account ?? "x").slice(-4)}-c${cy.id}-exit-${att.a}`;
    const intent = await one(`insert into intents(env,cycle_id,leg,attempt,client_order_id,side,qty,order_type,reason,policy_version,status) values($1,$2,'exit',$3,$4,'sell',$5,'market',$6,$7,'approved') returning id`,
      [c.env, cy.id, att.a, cid, qty, `Mandatory exit: holding deadline ${dl.toISOString()}`, policy.version]);
    await q(`update cycles set state='exiting', exit_cause=coalesce(exit_cause,'deadline') where id=$1`, [cy.id]);
    await submitIntent(c, Number(intent!.id), { symbol: cy.symbol, qty, side: "sell", type: "market", client_order_id: cid });
    acted++;
  }
  // Escalate unresolved exits near close
  const unresolved = await q(`select id, symbol from cycles where env=$1 and state in ('open','exiting') and deadline_at <= $2`, [c.env, new Date(c.now.getTime() + 30 * MIN)]);
  for (const u of unresolved) if (c.now.getTime() > new Date(s.closeAt).getTime() - 30 * MIN)
    await incident(c.env, "high", "EXIT_UNRESOLVED", `cycle ${u.id} ${u.symbol} not flat within 30 min of deadline`, `exit-${u.id}-30`);
  // Cancel stale entry remainders (> 5 min working)
  const stale = await q(`select b.id from broker_orders b join intents i on i.id=b.intent_id where i.env=$1 and i.leg='entry' and b.status in ('new','accepted','partially_filled','pending_new') and b.submitted_at < $2`, [c.env, new Date(c.now.getTime() - SCHEDULE.staleRemainderMin * MIN)]);
  for (const b of stale) await broker.cancel(b.id).catch(() => {});
  return `exit orders ${acted}, stale cancels ${stale.length}`;
}

async function submitIntent(c: Ctx, intentId: number, o: { symbol: string; qty: number; side: "buy" | "sell"; type: "limit" | "market"; limit_price?: string; client_order_id: string }) {
  await q(`update intents set status='submitted' where id=$1`, [intentId]);
  try {
    const r: Order = await broker.submit(o);
    await q(`insert into broker_orders(id,env,intent_id,client_order_id,symbol,side,qty,filled_qty,status,limit_price,submitted_at,updated_at,raw) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict(id) do nothing`,
      [r.id, c.env, intentId, r.client_order_id, r.symbol, r.side, r.qty, r.filled_qty, r.status, r.limit_price, r.submitted_at, r.updated_at, r]);
    await q(`update intents set status='working' where id=$1`, [intentId]);
  } catch (e) {
    if (e instanceof BrokerError && e.kind === "rejected") { await q(`update intents set status='terminal' where id=$1`, [intentId]); throw e; }
    // Unknown outcome: never blind-retry. Look up by client id.
    await q(`update intents set status='unknown' where id=$1`, [intentId]);
    try {
      const r = await broker.orderByClientId(o.client_order_id);
      await q(`insert into broker_orders(id,env,intent_id,client_order_id,symbol,side,qty,filled_qty,status,limit_price,submitted_at,updated_at,raw) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict(id) do nothing`,
        [r.id, c.env, intentId, r.client_order_id, r.symbol, r.side, r.qty, r.filled_qty, r.status, r.limit_price, r.submitted_at, r.updated_at, r]);
      await q(`update intents set status='working' where id=$1`, [intentId]);
    } catch {
      await incident(c.env, "high", "ORDER_UNKNOWN", `intent ${intentId} outcome unknown; reservation held`, `unknown-${intentId}`);
    }
  }
}

/** Resolve intents left 'unknown' or 'submitted' by an earlier tick. */
async function resolveUnknown(c: Ctx) {
  const rows = await q(`select i.id, i.client_order_id from intents i left join broker_orders b on b.intent_id=i.id where i.env=$1 and i.status in ('submitted','unknown') and b.id is null`, [c.env]);
  for (const r of rows) {
    try {
      const o = await broker.orderByClientId(r.client_order_id);
      await q(`insert into broker_orders(id,env,intent_id,client_order_id,symbol,side,qty,filled_qty,status,limit_price,submitted_at,updated_at,raw) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict(id) do nothing`,
        [o.id, c.env, r.id, o.client_order_id, o.symbol, o.side, o.qty, o.filled_qty, o.status, o.limit_price, o.submitted_at, o.updated_at, o]);
      await q(`update intents set status='working' where id=$1`, [r.id]);
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) {
        // Broker has no such order: the submit never landed. Mark terminal; the reservation releases.
        await q(`update intents set status='terminal' where id=$1`, [r.id]);
      }
    }
  }
  return rows.length;
}

// ---------------------------------------------------------------------------
// Policy inbox
async function inbox(c: Ctx): Promise<string> {
  if (!has("GMAIL_USER") || !has("GMAIL_APP_PASSWORD")) throw new Error("mail unavailable: GMAIL_USER/GMAIL_APP_PASSWORD missing");
  const st = await one(`select cursor from job_state where env=$1 and name='inbox'`, [c.env]);
  const cur = st?.cursor ? JSON.parse(st.cursor) : null;
  let afterUid = cur?.uid ?? 0;
  const { uidvalidity, messages } = await fetchInbox(afterUid, 10, new Date(times(c.pilot[0]).openAt.getTime() - 24 * 60 * MIN));
  if (cur && String(cur.uidvalidity) !== String(uidvalidity)) {
    await incident(c.env, "high", "UIDVALIDITY_CHANGED", "mailbox UIDVALIDITY changed; re-scanning from pilot start", `uidv-${uidvalidity}`);
    afterUid = 0;
  }
  if (!cur) {
    // First run: only consider mail received from pilot start; older mail is stale.
    afterUid = 0;
  }
  let applied = 0;
  const pilotStartAt = times(c.pilot[0]).openAt.getTime() - 24 * 60 * MIN;
  for (const m of messages) {
    const selfTest = /^\[AC-SELFTEST\]/.test(m.subject) || (m.messageId ?? "").includes("selftest.anchorline");
    const v = verifySender(m.from, m.authResults, ASSIGNMENT.authorizedSender, ASSIGNMENT.senderDomain);
    const ownSent = (m.messageId ?? "").includes("@anchorline.");
    let classification: string, reason: string, normalized: string | null = null;
    let parsed: ReturnType<typeof parseInstruction> | null = null;
    if (selfTest || ownSent) { classification = "self_test"; reason = "own message; excluded from policy"; }
    else if (!v.trusted) { classification = "unauthorized"; reason = v.reason; }
    else if (m.internalDate.getTime() < pilotStartAt) { classification = "invalid"; reason = "stale pre-pilot instruction"; }
    else {
      parsed = parseInstruction(m.text, m.internalDate, c.sessions);
      classification = parsed.classification; reason = parsed.reason; normalized = m.text.slice(0, 4000);
    }
    await tx(async (db) => {
      const ins = await db.query(`insert into messages(env,mailbox,uidvalidity,uid,message_id,from_addr,subject_hash,body_hash,received_at,auth_verdict,classification,reason,parser_version,normalized_text)
        values($1,'INBOX',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict do nothing returning id`,
        [c.env, String(m.uidvalidity), m.uid, m.messageId, v.trusted ? ASSIGNMENT.authorizedSender : "redacted", sha(m.subject), sha(m.text), m.internalDate,
          selfTest || ownSent ? "self_test" : v.trusted ? "trusted" : "untrusted", classification, reason, settings.parserVersion, v.trusted ? normalized : null]);
      const msgId = ins.rows[0]?.id;
      if (!msgId || !parsed || parsed.classification !== "applied") return;
      const curP = (await db.query(`select id, version, rules from policies where env=$1 and status='active' order by version desc limit 1 for update`, [c.env])).rows[0];
      const prevRules: Rules = curP ? { ...DEFAULT_RULES, ...curP.rules } : DEFAULT_RULES;
      const { rules, diff } = applyChanges(prevRules, parsed.changes);
      if (JSON.stringify(rules) === JSON.stringify(prevRules)) {
        await db.query(`update messages set classification='duplicate', reason='no change from active policy' where id=$1`, [msgId]);
        return;
      }
      if (curP) await db.query(`update policies set status='superseded' where id=$1`, [curP.id]);
      const ver = (curP?.version ?? 1) + 1;
      if (!curP) await db.query(`insert into policies(env,version,effective_at,rules,diff,status) values($1,1,$2,$3,'[]','superseded')`, [c.env, new Date(`${ASSIGNMENT.pilotStart}T00:00:00Z`), DEFAULT_RULES]);
      const parent = curP?.id ?? (await db.query(`select id from policies where env=$1 and version=1`, [c.env])).rows[0].id;
      await db.query(`insert into policies(env,version,parent_id,message_id,received_at,effective_at,rules,diff,status) values($1,$2,$3,$4,$5,$6,$7,$8,'active')`,
        [c.env, ver, parent, msgId, m.internalDate, parsed.effectiveAt, rules, JSON.stringify(diff)]);
      // Invalidate approved-but-unsent intents; they will be re-sized under the new limits.
      await db.query(`update intents set status='invalidated' where env=$1 and status='approved' and leg='entry'`, [c.env]);
      applied++;
    });
    afterUid = Math.max(afterUid, m.uid);
  }
  await q(`update job_state set cursor=$3 where env=$1 and name=$2`, [c.env, "inbox", JSON.stringify({ uidvalidity: String(uidvalidity), uid: afterUid })]);
  if (applied) {
    // In-flight change: cancel working buys that no longer fit; next tick re-checks and trims.
    const p = await currentPolicy(c.env);
    const working = await q(`select b.id, b.symbol from broker_orders b join intents i on i.id=b.intent_id where i.env=$1 and b.side='buy' and b.status in ('new','accepted','partially_filled','pending_new')`, [c.env]);
    for (const w of working) if (entryBlockedBy(p.rules, w.symbol, c.now) || p.rules.cap < 0.1) await broker.cancel(w.id).catch(() => {});
  }
  return `messages ${messages.length}, applied ${applied}`;
}

// ---------------------------------------------------------------------------
// News ingest (Alpaca news; Benzinga-sourced). Stories → events.
async function news(c: Ctx): Promise<{ note: string; ran: boolean }> {
  const st = await one(`select cursor from job_state where env=$1 and name='news'`, [c.env]);
  const prior = [...c.sessions].reverse().find((s) => times(s).closeAt < c.now);
  let ev = 0;
  const handle = async (raw: Item): Promise<"inserted" | "duplicate" | "filtered"> => {
      const it = raw as NewsItem;
      const pub = new Date(it.created_at);
      if (!it.symbols?.length || it.symbols.length > 3) return "filtered"; // multi-name roundups are not issuer-specific
      if (!/^[A-Z]{1,5}$/.test(it.symbols[0])) return "filtered"; // US common-stock symbol shape only; saves model calls
      if (!freshness(pub, c.now, prior ? times(prior).closeAt : null).ok) return "filtered";
      if (!/^https:\/\//.test(it.url ?? "")) return "filtered";
      const excerpt = `${it.headline}\n${(it.summary ?? "").replace(/<[^>]+>/g, " ")}`.slice(0, 2000);
      const s = await one(`insert into stories(env,provider,provider_id,canonical_hash,url,publisher,source_id,title,excerpt,symbols,published_at)
        values($1,'alpaca',$2,$3,$4,$5,'alpaca:benzinga',$6,$7,$8,$9) on conflict(env,canonical_hash) do nothing returning id`,
        [c.env, String(it.id), sha(`alpaca:${it.id}`), canonicalUrl(it.url), it.source || "benzinga", it.headline.slice(0, 300), excerpt, it.symbols, pub]);
      if (!s) return "duplicate";
      const ticker = it.symbols[0];
      // Cluster with recent stories on the same ticker.
      const recent = await q(`select e.id, st.title from events e join stories st on st.id=e.primary_story_id where e.env=$1 and e.ticker=$2 and st.published_at > $3`, [c.env, ticker, new Date(pub.getTime() - 96 * 60 * MIN)]);
      const match = recent.find((x) => sameEvent(x.title, it.headline));
      if (match) {
        await q(`insert into event_stories values($1,$2) on conflict do nothing`, [match.id, s.id]);
      } else {
        const e = await one(`insert into events(env,ticker,fingerprint,primary_story_id) values($1,$2,$3,$4) on conflict do nothing returning id`, [c.env, ticker, sha(`${ticker}|${it.headline.toLowerCase()}`), s.id]);
        if (e) { await q(`insert into event_stories values($1,$2) on conflict do nothing`, [e.id, s.id]); ev++; }
      }
      return "inserted";
    };
  const r = await ingestNews({
    now: c.now,
    timeLeft: () => left(c),
    state: parseState(st?.cursor),
    fetchPage: async (start, token) => { const res = await broker.news(start, token); return { items: res.news, next: res.next_page_token }; },
    handle,
  });
  let state = addGap(r.state, r.gap);
  if (r.ran) await q(`update job_state set cursor=$3 where env=$1 and name=$2`, [c.env, "news", JSON.stringify(state)]);
  if (r.gap) await incident(c.env, "low", "NEWS_GAP", `stories published ${r.gap.from} to ${r.gap.to} were not read this cycle; queued for recovery`, `news-gap-${r.gap.to.slice(0, 13)}`);
  // Spare time only: one bounded page of the newest unresolved gap, after the fresh feed.
  let gapNote = "";
  if (r.ran && left(c) > 12_000 && state.gaps?.length) {
    try {
      const g = await recoverGap({ now: c.now, timeLeft: () => left(c), state,
        fetchRange: async (from, to) => { const res = await broker.news(from, undefined, to); return { items: res.news, next: res.next_page_token }; }, handle });
      state = g.state;
      await q(`update job_state set cursor=$3 where env=$1 and name=$2`, [c.env, "news", JSON.stringify(state)]);
      gapNote = `; gap ${g.status} (${g.inserted} new), ${state.gaps?.length ?? 0} open`;
    } catch (e) { gapNote = `; gap recovery deferred (${(e as Error).message.slice(0, 60)})`; }
  }
  if (!r.ran) return { note: r.reason, ran: false };
  return { note: `${r.reason}; stories ${r.inserted} new, ${r.duplicates} duplicate, ${r.filtered} filtered; new events ${ev}${gapNote}`, ran: true };
}

// ---------------------------------------------------------------------------
// Research: bounded model calls per tick, capped per day.
async function researchStep(c: Ctx): Promise<{ note: string; ran: boolean }> {
  if (!has("GEMINI_API_KEY")) throw new Error("research unavailable: GEMINI_API_KEY missing; entries paused, exits unaffected");
  const remaining = sessionsRemaining(c.pilot, c.now);
  if (remaining === 0) return { note: "pilot over", ran: false };
  const finalDay = currentSession(c.sessions, c.now)?.date === c.pilot[c.pilot.length - 1].date;
  const prior = [...c.sessions].reverse().find((s) => times(s).closeAt < c.now);
  const policy = await currentPolicy(c.env);
  await markStaleUnknown(c.env);
  // Cheap pre-check: when capped or cooling down, touch no event and call nothing.
  const pre = await budgetStatus(c.env);
  if (!pre.admission.ok) {
    const nextAt = pre.admission.nextAt;
    await q(`insert into job_state(env,name) values($1,'research_state') on conflict do nothing`, [c.env]);
    const prev0 = await one(`select cursor from job_state where env=$1 and name='research_state'`, [c.env]);
    await q(`update job_state set cursor=$2 where env=$1 and name='research_state'`, [c.env, JSON.stringify({ ...(prev0?.cursor ? JSON.parse(prev0.cursor) : {}), lastOutcome: pre.admission.reason, lastOutcomeAt: new Date().toISOString(), nextAt, note: `${pre.used}/${pre.cap} counted` })]);
    if (pre.admission.reason === "deferred_budget") await incident(c.env, "high", "MODEL_QUOTA", `rolling model limit reached (${pre.used}/${pre.cap}); research deferred until ${nextAt ?? "capacity returns"}; exits and reports unaffected`, `quota-${etDate(c.now)}`);
    return { note: `${pre.admission.reason}: ${pre.used}/${pre.cap} counted; next ${nextAt}`, ran: false };
  }
  // A worker that died mid-analysis leaves its event claimed; requeue after 10 minutes (its slot stays counted).
  await q(`update events set status='new', status_reason='requeued after an interrupted run', status_at=now() where env=$1 and status='analysing' and status_at < now() - interval '10 minutes'`, [c.env]);

  type Row = { id: number; ticker: string; sid: number; publisher: string; published_at: Date; excerpt: string; title: string; source_id: string };
  const rows = new Map<number, Row>();
  const inputs = new Map<number, ResearchInput>();
  const weights = new Map<number, { id: number; weight: number }>();
  const meta = (id: number) => ({ runId: c.runId, eventId: id, sessionDate: etDate(c.now) });
  const lastCall = new Map<number, ModelCall>();

  const r = await runResearch({
    timeLeft: () => left(c),
    claim: async (exclude) => {
      const e = await one(`update events set status='analysing', status_at=now() where id = (
          select e.id from events e join stories st on st.id=e.primary_story_id
          where e.env=$1 and e.status='new' and not (e.id = any($2::bigint[]))
          order by st.published_at desc, e.id desc limit 1 for update of e skip locked)
        returning id`, [c.env, exclude]);
      if (!e) return null;
      const full = await one(`select e.id, e.ticker, st.id sid, st.publisher, st.published_at, st.excerpt, st.title, st.source_id from events e join stories st on st.id=e.primary_story_id where e.id=$1`, [e.id]);
      rows.set(Number(e.id), full as Row);
      const sv = await row(`select id, weight from source_versions where source_id=$1 order by id desc limit 1`, [full!.source_id]);
      weights.set(Number(e.id), { id: Number(sv.id), weight: Number(sv.weight) });
      return { id: Number(e.id) };
    },
    release: async (e, reason) => { await q(`update events set status='new', status_reason=$2, status_at=now() where id=$1`, [e.id, reason]); },
    screen: async (e) => {
      const ev = rows.get(e.id)!;
      if (await one(`select 1 from decisions where event_id=$1`, [e.id])) return { ok: false, status: "duplicate", reason: "already decided" };
      if (!freshness(new Date(ev.published_at), c.now, prior ? times(prior).closeAt : null).ok) return { ok: false, status: "expired", reason: "story no longer fresh under the 24 h / prior-close rule" };
      if (!/^[A-Z]{1,5}$/.test(ev.ticker)) return { ok: false, status: "ineligible", reason: "not a US common-stock symbol" };
      let asset;
      try { asset = await broker.asset(ev.ticker); } catch (err) {
        if (err instanceof BrokerError && err.status === 404) return { ok: false, status: "ineligible", reason: "symbol not listed at the broker" };
        return { ok: false, status: "deferred", reason: "broker asset lookup unavailable" };
      }
      if (!asset.tradable || asset.status !== "active" || asset.class !== "us_equity" || /[.\-/]/.test(asset.symbol)) return { ok: false, status: "ineligible", reason: "not a tradable US common stock" };
      const im = issuerMatches(asset.name, `${ev.title}\n${ev.excerpt}`);
      if (!im.ok) return { ok: false, status: "ineligible", reason: im.why };
      return { ok: true };
    },
    markScreened: async (e, p) => { await q(`update events set status=$2, status_reason=$3, status_at=now() where id=$1`, [e.id, p.status, p.reason]); },
    reserve: async (e, seq, purpose) => reserve(c.env, { runId: c.runId, eventId: e.id, seq, purpose }),
    dispatch: async (e, correction) => {
      let input = inputs.get(e.id);
      if (!input) {
        const ev = rows.get(e.id)!;
        const others = await q(`select st.id, st.publisher, st.published_at, st.excerpt from event_stories es join stories st on st.id=es.story_id where es.event_id=$1 and st.id<>$2 limit 2`, [e.id, ev.sid]);
        input = {
          eventId: String(e.id), asOfUTC: c.now.toISOString(), tickerCandidates: [ev.ticker], priorFacts: [],
          sources: [{ id: String(ev.sid), publisher: ev.publisher, publishedAt: new Date(ev.published_at).toISOString(), excerpt: ev.excerpt }, ...others.map((s) => ({ id: String(s.id), publisher: s.publisher, publishedAt: new Date(s.published_at).toISOString(), excerpt: s.excerpt }))],
          remainingSessions: remaining,
        };
        inputs.set(e.id, input);
      }
      const call = await dispatch(input, correction);
      lastCall.set(e.id, call);
      return { category: call.category, output: call.output };
    },
    finalize: async (e, attemptId, call, validation) => {
      await finalize(c.env, attemptId, lastCall.get(e.id)!, call.category, validation, meta(e.id));
    },
    check: (e, output) => {
      const parsed = Memo.safeParse(output);
      if (!parsed.success) { const i = parsed.error.issues[0]; return { kind: "schema_invalid", error: `${i?.path.join(".") || "root"}: ${i?.message ?? "invalid"}` }; }
      return { kind: "valid", verdict: { output, v: validateMemo(output, inputs.get(e.id)!, weights.get(e.id)!.weight, finalDay) } };
    },
    decide: async (e, verdict) => {
      const { output, v } = verdict as { output: Record<string, unknown>; v: ReturnType<typeof validateMemo> };
      const sv = weights.get(e.id)!;
      await q(`insert into decisions(env,event_id,run_id,policy_id,model,prompt_version,source_weight,source_version_id,memo,score,action,skip_code,reason) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict do nothing`,
        [c.env, e.id, c.runId, policy.id, settings.geminiModel(), settings.promptVersion, sv.weight, sv.id, output, v.score, v.action, v.action === "skip" ? v.code : null, v.reason]);
      await q(`update events set status='evaluated', status_reason=null, status_at=now() where id=$1`, [e.id]);
    },
    unscored: async (e, code, detail) => {
      const sv = weights.get(e.id) ?? { id: null, weight: null };
      await q(`insert into decisions(env,event_id,run_id,policy_id,model,prompt_version,source_weight,source_version_id,action,skip_code,reason) values($1,$2,$3,$4,$5,$6,$7,$8,'skip',$9,$10) on conflict do nothing`,
        [c.env, e.id, c.runId, policy.id, settings.geminiModel(), settings.promptVersion, sv.weight, sv.id, code, `unscored technical outcome: ${detail}`.slice(0, 500)]);
      await q(`update events set status=$2, status_reason=$3, status_at=now() where id=$1`, [e.id, code === "MODEL_FAILURE" ? "failed" : "evaluated", detail.slice(0, 200)]);
    },
    techFailure: async (e, detail) => (await one(`update events set tech_failures=tech_failures+1, status_reason=$2 where id=$1 returning tech_failures`, [e.id, detail]))!.tech_failures,
  });

  await q(`insert into job_state(env,name) values($1,'research_state') on conflict do nothing`, [c.env]);
  const prev = await one(`select cursor from job_state where env=$1 and name='research_state'`, [c.env]);
  const state = { ...(prev?.cursor ? JSON.parse(prev.cursor) : {}), lastOutcome: r.outcome, lastOutcomeAt: new Date().toISOString(), nextAt: r.nextAt, note: r.note, ...(r.scored ? { lastValidAt: new Date().toISOString() } : {}) };
  await q(`update job_state set cursor=$2 where env=$1 and name='research_state'`, [c.env, JSON.stringify(state)]);
  if (r.outcome === "deferred_budget") await incident(c.env, "high", "MODEL_QUOTA", `rolling model limit reached; research deferred until ${r.nextAt ?? "capacity returns"}; exits and reports unaffected`, `quota-${etDate(c.now)}`);
  if (r.outcome === "rate_limited") await incident(c.env, "high", "MODEL_RATE_LIMIT", "provider returned 429; research cooling down", `429-${etDate(c.now)}-${c.now.getUTCHours()}`);
  if (r.outcome === "failed") {
    await incident(c.env, "critical", "MODEL_AUTH", "model configuration error; research paused, exits unaffected", `model-auth-${etDate(c.now)}`);
    throw new Error(`research failed: ${r.note}`);
  }
  return { note: `${r.outcome}: ${r.note}${Object.keys(r.screened).length ? `; screened ${JSON.stringify(r.screened)}` : ""}`, ran: r.outcome === "completed" };
}


// ---------------------------------------------------------------------------
// Entries: deterministic gates, then risk reservation, then dispatch.
async function entries(c: Ctx): Promise<string> {
  const ctl = await one(`select entries_enabled, stop_reason from control where env=$1`, [c.env]);
  if (!ctl?.entries_enabled) return "entries disabled";
  if (ctl.stop_reason) return `stopped: ${ctl.stop_reason}`;
  if (!externalWritesAllowed()) return "external writes disabled in this environment";
  const policy = await currentPolicy(c.env);
  const w = inEntryWindow(c.sessions, c.now, c.pilot[c.pilot.length - 1].date, policy.rules.entryWindowEt);
  if (!w.ok) return w.why!;
  if (!(await fresh(c.env, "reconcile", 2))) return "blocked: reconcile stale";
  if (!(await fresh(c.env, "inbox", 3))) return "blocked: policy inbox check overdue";
  const blocking = await row(`select count(*)::int n from incidents where env=$1 and closed_at is null and kind in ('UNKNOWN_ORDER','UNEXPLAINED_POSITION','ACCOUNT_MISMATCH','ORDER_UNKNOWN','NONPOSITIVE_CASH')`, [c.env]);
  if (blocking.n) return `blocked: ${blocking.n} open incident(s)`;

  const cands = await q(`select d.id, d.score, d.reason, e.ticker, e.id event_id, st.title, st.excerpt from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id
    where d.env=$1 and d.action='consider' and d.created_at > $2
      and not exists (select 1 from cycles cy where cy.decision_id=d.id)
      and not exists (select 1 from risk_checks rc where rc.decision_id=d.id and rc.refusal is not null and rc.created_at > now() - interval '10 minutes')
    order by d.score desc, d.created_at desc, d.id limit 3`, [c.env, new Date(c.now.getTime() - 180 * MIN)]);
  let placed = 0;
  for (const d of cands) {
    if (left(c) < 6000) break;
    const refuse = async (refusal: string, inputs: object = {}, arithmetic: object = {}) =>
      q(`insert into risk_checks(decision_id,policy_id,inputs,arithmetic,refusal) values($1,$2,$3,$4,$5)`, [d.id, policy.id, inputs, arithmetic, refusal]);
    const pb = entryBlockedBy(policy.rules, d.ticker, c.now);
    if (pb) { await refuse(pb); continue; }
    let asset;
    try { asset = await broker.asset(d.ticker); } catch { await refuse("ASSET_UNKNOWN"); continue; }
    if (!asset.tradable || asset.status !== "active" || asset.class !== "us_equity" || /[.\-/]/.test(asset.symbol)) { await refuse("NOT_TRADABLE_COMMON_STOCK"); continue; }
    const im = issuerMatches(asset.name, `${d.title}\n${d.excerpt}`);
    if (!im.ok) { await refuse(`TICKER_CONFLICT: ${im.why}`); continue; }
    const [acct, opens, quote, positions] = await Promise.all([broker.account(), broker.openOrders(), broker.latestQuote(d.ticker), broker.positions()]);
    const pos = positions.find((p) => p.symbol === d.ticker);
    const sameBuys = opens.filter((o) => o.symbol === d.ticker && o.side === "buy");
    const allBuys = opens.filter((o) => o.side === "buy");
    const notional = (os: Order[]) => os.reduce((a, o) => a.add(new Decimal(o.qty).sub(o.filled_qty).mul(o.limit_price ?? "0")), new Decimal(0)).toFixed(2);
    const unsent = await row(`select coalesce(sum(reserved_usd),0)::text t from intents where env=$1 and status in ('approved','submitted','unknown') and leg='entry'`, [c.env]);
    const active = await one(`select 1 from cycles where env=$1 and symbol=$2 and state in ('pending','open','exiting')`, [c.env, d.ticker]);
    const qt = quote.quote;
    const age = qt?.t ? (c.now.getTime() - new Date(qt.t).getTime()) / 1000 : null;
    const mark = Math.max(Number(pos?.current_price ?? 0), qt?.ap ?? 0, qt?.bp ?? 0);
    const inputs = {
      equity: acct.equity, cash: acct.cash, heldShares: pos?.qty ?? "0", conservativeMark: String(mark || qt?.ap || 0),
      pendingBuyNotional: notional(sameBuys), allPendingBuyNotional: notional(allBuys), unsubmittedReservations: unsent.t, sameSymbolReservations: "0",
      bid: qt?.bp ? String(qt.bp) : null, ask: qt?.ap ? String(qt.ap) : null, quoteAgeSec: age === null ? null : Math.round(age), hasActiveCycle: Boolean(active), rules: policy.rules,
    };
    const r = sizeEntry(inputs);
    if (!r.ok) { await refuse(r.refusal, { ...inputs, account: "redacted", policyVersion: policy.version, quoteAt: qt?.t }, r.arithmetic); continue; }
    // Reserve atomically: cycle + risk check + intent; unique active-cycle index blocks races.
    let intentId: number, cid: string;
    try {
      ({ intentId, cid } = await tx(async (db) => {
        const latest = (await db.query(`select version from policies where env=$1 and status='active' order by version desc limit 1 for update`, [c.env])).rows[0];
        if ((latest?.version ?? 0) !== policy.version) throw new Error("POLICY_CHANGED");
        const rc = (await db.query(`insert into risk_checks(decision_id,policy_id,inputs,arithmetic,approved_usd,approved_qty,limit_price,expires_at) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [d.id, policy.id, { ...inputs, policyVersion: policy.version, quoteAt: qt?.t }, r.arithmetic, r.approvedUsd, r.qty, r.limitPrice, new Date(c.now.getTime() + 2 * MIN)])).rows[0];
        const cy = (await db.query(`insert into cycles(env,account,symbol,decision_id) values($1,$2,$3,$4) returning id`, [c.env, acct.account_number, d.ticker, d.id])).rows[0];
        const cid = `al-${c.env.slice(0, 4)}-${acct.account_number.slice(-4)}-c${cy.id}-entry-1`;
        const it = (await db.query(`insert into intents(env,cycle_id,risk_check_id,leg,attempt,client_order_id,side,qty,limit_price,order_type,reason,reserved_usd,policy_version) values($1,$2,$3,'entry',1,$4,'buy',$5,$6,'limit',$7,$8,$9) returning id`,
          [c.env, cy.id, rc.id, cid, r.qty, r.limitPrice, d.reason, r.approvedUsd, policy.version])).rows[0];
        return { intentId: Number(it.id), cid };
      }));
    } catch (e) {
      await refuse(`RESERVATION_FAILED: ${(e as Error).message.slice(0, 80)}`);
      continue;
    }
    // Final dispatch check: policy version unchanged since reservation.
    const now2 = await currentPolicy(c.env);
    if (now2.version !== policy.version) { await q(`update intents set status='invalidated' where id=$1`, [intentId]); continue; }
    await submitIntent(c, intentId, { symbol: d.ticker, qty: r.qty, side: "buy", type: "limit", limit_price: r.limitPrice, client_order_id: cid });
    placed++;
  }
  return `candidates ${cands.length}, placed ${placed}`;
}

// ---------------------------------------------------------------------------
// Reports: cutoff open-35, dispatch open-30, verify open-15. Late is labelled.
async function reports(c: Ctx): Promise<string> {
  const target = nextSession(c.pilot, new Date(c.now.getTime() - 60 * MIN)) ?? null;
  const notes: string[] = [];
  if (target) {
    const cutoff = new Date(target.openAt.getTime() + SCHEDULE.reportCutoffMin * MIN);
    if (c.now >= cutoff && c.now < target.closeAt) notes.push(await makeAndSend(c, target.date, "preopen", cutoff, c.now > target.openAt));
  }
  // Final post-close recap after the last pilot session.
  const last = times(c.pilot[c.pilot.length - 1]);
  if (c.now.getTime() >= last.closeAt.getTime() + SCHEDULE.closeReconcileMin * MIN) notes.push(await makeAndSend(c, last.date, "final", new Date(last.closeAt.getTime() + SCHEDULE.closeReconcileMin * MIN), false));
  return notes.join("; ") || "no report due";
}

async function makeAndSend(c: Ctx, sessionDate: string, type: "preopen" | "final", cutoff: Date, late: boolean): Promise<string> {
  const to = settings.reportRecipient();
  let rep = await one(`select * from reports where env=$1 and session_date=$2 and type=$3 and recipient=$4`, [c.env, sessionDate, type, to]);
  if (!rep) {
    const prev = await one(`select cutoff_to from reports where env=$1 and recipient=$2 and cutoff_to < $3 order by cutoff_to desc limit 1`, [c.env, to, cutoff]);
    const from = prev ? new Date(prev.cutoff_to) : new Date(`${ASSIGNMENT.pilotStart}T00:00:00-05:00`);
    const built = await buildReport(c.env, from, cutoff, sessionDate, type, c.pilot, late);
    const messageId = `<ac-${sessionDate}-${type}-${sha(to).slice(0, 8)}@anchorline.pilot>`;
    rep = await one(`insert into reports(env,session_date,type,recipient,cutoff_from,cutoff_to,subject,message_id,body_text,body_html,snapshot,late) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing returning *`,
      [c.env, sessionDate, type, to, from, cutoff, built.subject, messageId, built.text, built.html, built.snapshot, late]);
    if (!rep) return "report race";
    for (const it of built.items) await q(`insert into report_items(report_id,cycle_id,decision_id,fill_id) values($1,$2,$3,$4)`, [rep.id, it.cycleId ?? null, it.decisionId ?? null, it.fillId ?? null]);
  }
  if (rep.status === "confirmed") return `${type} ${sessionDate} confirmed`;
  if (!externalWritesAllowed()) return `${type} ${sessionDate} rendered (writes disabled)`;
  if (!has("GMAIL_APP_PASSWORD")) { await incident(c.env, "critical", "REPORT_BLOCKED", "mail credentials missing; report not sent", `rep-${sessionDate}-${type}`); return "mail unavailable"; }
  // Before any (re)send, check Sent for the deterministic Message-ID.
  if (rep.status === "accepted" || (await one(`select 1 from delivery_attempts where report_id=$1`, [rep.id]))) {
    if (await inSent(rep.message_id)) {
      await q(`update reports set status='confirmed' where id=$1`, [rep.id]);
      await q(`insert into delivery_attempts(report_id,outcome) values($1,'confirmed_in_sent')`, [rep.id]);
      return `${type} ${sessionDate} confirmed in Sent`;
    }
    if (rep.status === "accepted") return `${type} ${sessionDate} accepted, awaiting Sent confirmation`;
    const n = await row(`select count(*)::int n from delivery_attempts where report_id=$1`, [rep.id]);
    if (n.n >= 4) { await incident(c.env, "critical", "REPORT_FAILED", `${type} ${sessionDate} not delivered after ${n.n} attempts`, `repfail-${rep.id}`); return "gave up"; }
  }
  try {
    const r = await send({ to, subject: rep.subject, text: rep.body_text, html: rep.body_html, messageId: rep.message_id });
    await q(`insert into delivery_attempts(report_id,outcome,smtp_response) values($1,$2,$3)`, [rep.id, r.accepted ? "accepted" : "permanent", r.response]);
    if (r.accepted) await q(`update reports set status='accepted' where id=$1`, [rep.id]);
    return `${type} ${sessionDate} ${r.accepted ? "accepted by SMTP" : "rejected"}`;
  } catch (e) {
    await q(`insert into delivery_attempts(report_id,outcome,smtp_response) values($1,'transient',$2)`, [rep.id, (e as Error).message.slice(0, 200)]);
    return `${type} ${sessionDate} send error`;
  }
}

// ---------------------------------------------------------------------------
export async function tick(budgetMs = 20000): Promise<{ runId: number; steps: Ctx["steps"] }> {
  const env = appEnv();
  const holder = randomUUID();
  const lease = await one(`insert into leases(name,holder,until) values('tick',$1,now()+interval '45 seconds')
    on conflict(name) do update set holder=$1, until=now()+interval '45 seconds' where leases.until < now() returning holder`, [holder]);
  if (!lease) return { runId: 0, steps: [{ step: "lease", ok: true, note: "another tick holds the lease" }] };
  await q(`insert into control(env) values($1) on conflict do nothing`, [env]);
  const run = await one(`insert into runs(env) values($1) returning id`, [env]);
  const c: Ctx = { env, now: new Date(), deadline: Date.now() + budgetMs, runId: Number(run!.id), sessions: [], pilot: [], account: null, steps: [] };
  try {
    const cal = await broker.calendar("2026-12-01", "2026-12-31");
    c.sessions = cal.map((d) => ({ date: d.date, open: d.open, close: d.close }));
    c.pilot = pilotSessions(c.sessions, ASSIGNMENT.pilotStart, ASSIGNMENT.pilotEnd);
    if (!c.pilot.length) throw new Error("no pilot sessions in broker calendar");
    await q(`update runs set session_date=$2 where id=$1`, [c.runId, (currentSession(c.sessions, c.now) ?? nextSession(c.pilot, c.now))?.date ?? null]);
    const pilotOver = c.now > new Date(times(c.pilot[c.pilot.length - 1]).closeAt.getTime() + 60 * MIN);

    await job(c, "reconcile", async () => `${await reconcile(c)}; resolved ${await resolveUnknown(c)}`);
    await job(c, "exits", () => exits(c));
    if (!pilotOver) await job(c, "inbox", () => inbox(c));
    const next = currentSession(c.sessions, c.now) ?? nextSession(c.pilot, c.now);
    const activeWindow = next && c.now.getTime() >= next.openAt.getTime() - 120 * MIN && c.now < next.closeAt;
    if (!pilotOver && activeWindow) {
      await job(c, "news", () => news(c));
      await job(c, "research", () => researchStep(c));
      await job(c, "entries", () => entries(c));
    }
    await job(c, "reports", () => reports(c));
  } catch (e) {
    c.steps.push({ step: "tick", ok: false, note: (e as Error).message.slice(0, 200) });
  } finally {
    const status = c.steps.every((s) => s.ok) ? "ok" : c.steps.some((s) => s.ok) ? "partial" : "failed";
    await q(`update runs set finished_at=now(), status=$2, steps=$3 where id=$1`, [c.runId, status, JSON.stringify(c.steps)]);
    await q(`update leases set until=now() where name='tick' and holder=$1`, [holder]);
  }
  void SYSTEM_PROMPT;
  return { runId: c.runId, steps: c.steps };
}
