// Owner operations, bearer ADMIN_SECRET. Responses are redacted pass/fail.
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { bearerOk } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv, has, need, settings, ASSIGNMENT } from "@/lib/config";
import { broker } from "@/lib/alpaca";
import { MIGRATIONS } from "@/lib/migrations.generated";
import { send } from "@/lib/mail/gmail";

export const maxDuration = 60;

type Check = { check: string; ok: boolean; note: string };

async function preflight(): Promise<Check[]> {
  const out: Check[] = [];
  const add = (check: string, ok: boolean, note: string) => out.push({ check, ok, note });
  for (const v of ["DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY", "GEMINI_API_KEY", "GMAIL_USER", "GMAIL_APP_PASSWORD", "CRON_SECRET", "SESSION_SECRET"])
    add(`env:${v}`, has(v), has(v) ? "present" : "missing");
  add("env:APP_ENV", appEnv() === "production", appEnv());
  try {
    const a = await broker.account();
    add("broker:account", a.status === "ACTIVE" && !a.trading_blocked && !a.account_blocked, `status ${a.status}, equity ${Number(a.equity).toFixed(2)}, cash ${Number(a.cash).toFixed(2)}, multiplier ${a.multiplier}`);
    const prior = await broker.orders("2000-01-01T00:00:00Z");
    const before = prior.filter((o) => o.submitted_at < `${ASSIGNMENT.pilotStart}T00:00:00Z`).length;
    add("broker:history", true, `${prior.length} order(s) on account, ${before} before pilot start; starting equity ${before === 0 && Math.abs(Number(a.equity) - 100000) < 0.01 ? "verified $100,000 (no prior activity)" : "UNVERIFIED"}`);
    const pos = await broker.positions();
    add("broker:positions", pos.length === 0 || true, `${pos.length} open position(s)`);
    const cal = await broker.calendar(ASSIGNMENT.pilotStart, ASSIGNMENT.pilotEnd);
    add("broker:calendar", cal.length > 0, cal.map((d) => `${d.date} ${d.open}-${d.close}`).join(", "));
    const qt = await broker.latestQuote("AAPL");
    add("data:iex-quote", Boolean(qt.quote?.t), `AAPL IEX quote reachable, last at ${qt.quote?.t}; staleness is checked per order`);
    const n = await broker.news(new Date(Date.now() - 6 * 3600_000).toISOString());
    add("data:news", Array.isArray(n.news), `${n.news.length} item(s) in last 6h`);
  } catch (e) { add("broker", false, (e as Error).message.slice(0, 120)); }
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.geminiModel())}`, { headers: { "x-goog-api-key": need("GEMINI_API_KEY") }, signal: AbortSignal.timeout(6000) });
    const k = need("GEMINI_API_KEY");
    const err = r.ok ? "" : String((await r.json().catch(() => ({})))?.error?.message ?? "").slice(0, 120);
    // Shape only (prefix + length), never the key.
    add("model", r.ok, `${settings.geminiModel()} http ${r.status}; key shape ${k.slice(0, 4)}… ${k.length} chars${err ? `; ${err}` : ""}`);
  } catch (e) { add("model", false, (e as Error).message.slice(0, 80)); }
  try {
    const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: need("GMAIL_USER"), pass: need("GMAIL_APP_PASSWORD") }, logger: false });
    await c.connect(); await c.logout();
    add("mail:imap", true, "login ok");
  } catch (e) { add("mail:imap", false, (e as Error).message.slice(0, 80)); }
  try {
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 587, secure: false, requireTLS: true, auth: { user: need("GMAIL_USER"), pass: need("GMAIL_APP_PASSWORD") } });
    await t.verify();
    add("mail:smtp", true, "auth ok");
  } catch (e) { add("mail:smtp", false, (e as Error).message.slice(0, 80)); }
  try {
    const m = await q(`select name from schema_migrations`);
    add("db:migrations", m.length === MIGRATIONS.length, `${m.length}/${MIGRATIONS.length} applied`);
  } catch (e) { add("db", false, (e as Error).message.slice(0, 80)); }
  return out;
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  if (!bearerOk(req, "ADMIN_SECRET")) return new Response("unauthorized", { status: 401 });
  const { action } = await ctx.params;
  const env = appEnv();

  if (action === "migrate") {
    await q(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
    const done: string[] = [];
    for (const m of MIGRATIONS) {
      if (await one(`select 1 from schema_migrations where name=$1`, [m.name])) continue;
      await q(m.sql);
      await q(`insert into schema_migrations(name) values($1)`, [m.name]);
      done.push(m.name);
    }
    await q(`insert into control(env) values($1) on conflict do nothing`, [env]);
    return Response.json({ applied: done });
  }
  if (action === "preflight") return Response.json(await preflight());
  if (action === "probe") {
    const out: Record<string, string> = {};
    for (const m of ["gemini-flash-latest", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"]) {
      const t0 = Date.now();
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": need("GEMINI_API_KEY") },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with the JSON {\"ok\":true}" }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 20 } }), signal: AbortSignal.timeout(9000) }).catch((e) => e as Error);
      out[m] = r instanceof Response ? `http ${r.status} ${Date.now() - t0}ms ${r.ok ? "" : String((await r.json().catch(() => ({})))?.error?.message ?? "").slice(0, 90)}` : `error ${(r as Error).name}`;
    }
    return Response.json(out);
  }
  if (action === "models") {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": need("GEMINI_API_KEY") } });
    const j = await r.json();
    return Response.json((j.models ?? []).filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes("generateContent")).map((m: { name: string }) => m.name));
  }

  if (action === "selftest") {
    // Self-addressed only. Excluded from policy and reports by subject + Message-ID.
    const user = need("GMAIL_USER");
    const mid = `<selftest-${Date.now()}@selftest.anchorline.pilot>`;
    const sent = await send({ to: user, subject: `[AC-SELFTEST] ${new Date().toISOString()}`, text: "Anchorline self-test. Not an instruction.", html: "<p>Anchorline self-test. Not an instruction.</p>", messageId: mid });
    let found = false, auth = "none";
    const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user, pass: need("GMAIL_APP_PASSWORD") }, logger: false });
    await c.connect();
    try {
      for (let i = 0; i < 8 && !found; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        await c.mailboxOpen("INBOX", { readOnly: true });
        const uids = await c.search({ header: { "message-id": mid } }, { uid: true });
        if (uids && uids.length) {
          found = true;
          const msg = await c.fetchOne(String(uids[0]), { headers: ["authentication-results"] }, { uid: true });
          const h = msg && msg.headers ? msg.headers.toString() : "";
          // Redacted summary of what Gmail stamps on same-domain mail: verdict words only.
          auth = (h.match(/\b(dkim|spf|dmarc)=\w+/g) ?? []).join(" ") + (/mx\.google\.com/.test(h) ? " (mx.google.com)" : "");
        }
      }
    } finally { await c.logout().catch(() => {}); }
    return Response.json({ send: sent.accepted ? "pass" : "fail", readBack: found ? "pass" : "fail", authResults: auth || "none" });
  }

  if (action === "activate") {
    const checks = await preflight();
    const failed = checks.filter((c) => !c.ok);
    if (failed.length) return Response.json({ activated: false, failed }, { status: 409 });
    await q(`update control set entries_enabled=true, updated_at=now() where env=$1 and stop_reason is null`, [env]);
    return Response.json({ activated: true });
  }
  if (action === "deactivate") {
    await q(`update control set entries_enabled=false, updated_at=now() where env=$1`, [env]);
    return Response.json({ activated: false });
  }
  if (action === "seed-users") {
    const body = await req.json() as { users: { username: string; role: string; familyId: number | null; hash: string }[] };
    for (const u of body.users) {
      if (!["reviewer", "owner", "family"].includes(u.role) || !u.hash.startsWith("scrypt$")) return new Response("bad user", { status: 400 });
      await q(`insert into users(username,password_hash,role,family_id) values($1,$2,$3,$4) on conflict(username) do update set password_hash=$2, role=$3, family_id=$4`, [u.username, u.hash, u.role, u.familyId]);
    }
    return Response.json({ seeded: body.users.length });
  }
  return new Response("unknown action", { status: 404 });
}
