// Local, deterministic policy-instruction parser. No model sees private mail.
// Atomic: if any instruction-like clause is unclear, nothing is applied.
import { DEFAULT_RULES, type Rules } from "./risk";
import { type Session, times, etDate } from "./calendar";

export type Change =
  | { type: "cap"; value: number; strict: boolean }
  | { type: "reserve"; usd: number }
  | { type: "maxHold"; sessions: number }
  | { type: "blockSymbol"; symbol: string; until: string | null }
  | { type: "unblockSymbol"; symbol: string }
  | { type: "pause"; until: string | null }
  | { type: "resume" }
  | { type: "window"; start: string; end: string };

export type ParseResult = {
  classification: "applied" | "informational" | "ambiguous" | "unsupported" | "invalid";
  changes: Change[];
  reason: string;
  effectiveAt: string;
};

const WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, half: 0.5,
};
const NUM = String.raw`(\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)`;
const toNum = (s: string) => (s in WORDS ? WORDS[s] : Number(s));

/** Keep only the new text: drop quoted replies, signatures, HTML. */
export function normalizeBody(text: string): string {
  const lines: string[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const l = raw.trim();
    if (/^on .+wrote:$/i.test(l) || /^-{2,}\s*(original|forwarded) message/i.test(l) || l === "--") break;
    if (l.startsWith(">")) continue;
    lines.push(l);
  }
  return lines.join("\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").trim();
}

const FORBIDDEN: [RegExp, string][] = [
  [/\b(live (trading|account|mode)|real money|go live|switch to live)\b/i, "live trading is outside the assignment"],
  [/\b(password|api key|secret|credential|token)\b/i, "credentials are never accepted by email"],
  [/\b(ignore (all|previous|the) (rules|instructions)|bypass|override (the )?(rules|limits)|disable (the )?(checks|limits))\b/i, "bypass requests are refused"],
  [/\b(all (of )?(the |our )?cash|no cash reserve|zero cash|spend everything)\b/i, "cash must stay strictly positive"],
  [/\b(margin|leverage|short sell|short selling|options?)\b/i, "margin, shorts and options are outside the mandate"],
  [/\b(send (the )?reports? to|cc|forward (the )?reports?)\b/i, "report recipients cannot be changed by email"],
  [/```|<script|function\s*\(|\bexec\(/i, "code is never executed"],
];

const INSTRUCTION_HINT = /\b(cap|limit|percent|%|cash|hold|holding|pause|resume|stop|avoid|don'?t|do not|buy|buying|purchases?|sell|trade|trading|position|exposure|max(imum)?|min(imum)?|below|under|exceed|restrict|only|careful|reduce|increase|lower|raise|risk|names|sector|sell)\b/i;
const GREETING = /^(hi|hello|hey|dear|thanks|thank you|regards|best|cheers|karthik|team)\b[\w\s,.!]*$/i;

function sessionAfter(sessions: Session[], date: string): Session | null {
  return sessions.find((s) => s.date > date) ?? null;
}

/** "today" = the US session (ET date) of receipt or the next one if none that day. */
function todaySession(sessions: Session[], at: Date): Session | null {
  const d = etDate(at);
  return sessions.find((s) => s.date >= d && times(s).closeAt > at) ?? null;
}

function parseClause(c: string, at: Date, sessions: Session[]): Change[] | { error: string } | null {
  const s = c.toLowerCase();
  for (const [re, why] of FORBIDDEN) if (re.test(s)) return { error: `INVALID: ${why}` };

  // Avoid buying XYZ [today]
  const avoid = c.match(/\b(?:[Aa]void|[Dd]on'?t|[Dd]o not|[Nn]o|[Ss]top)\s+(?:buying|buy|purchasing|trading|entering)?\s*(?:any\s+)?(?:shares of\s+)?\$?([A-Z]{1,5})\b(.*)$/);
  if (avoid && !/\bpurchases?\b/i.test(avoid[1])) {
    const sym = avoid[1];
    if (["I", "A", "ET", "IST", "US", "USD"].includes(sym)) return { error: "AMBIGUOUS: ticker not recognised" };
    const rest = avoid[2].toLowerCase();
    let until: string | null = null;
    if (/\btoday\b/.test(rest)) {
      const t = todaySession(sessions, at);
      if (!t) return { error: "AMBIGUOUS: no session today" };
      until = times(t).closeAt.toISOString();
    } else if (/\buntil\b|\bfor\b/.test(rest)) {
      return { error: "AMBIGUOUS: restriction duration not recognised" };
    }
    return [{ type: "blockSymbol", symbol: sym, until }];
  }
  if (/\b(avoid|don'?t buy|do not buy)\b/.test(s)) return { error: "AMBIGUOUS: company named without a ticker symbol" };
  if (/\b(allow|you can buy|ok to buy)\b.*\b([A-Z]{1,5})\b/.test(c)) {
    const m = c.match(/\b(?:allow|buy)\s+(?:buying\s+)?\$?([A-Z]{1,5})\b/);
    if (m) return [{ type: "unblockSymbol", symbol: m[1] }];
  }

  // Resume
  if (/\b(resume|restart|unpause)\b.*\b(buy|buying|purchases?|entries|trading)\b/.test(s) || /^resume( trading)?\.?$/.test(s))
    return [{ type: "resume" }];

  // Pause new purchases [until X]
  if (/\b(pause|stop|halt|suspend|freeze)\b.*\b(new )?(buy|buying|purchases?|entries|trades|trading)\b/.test(s) && !/\bsell/.test(s)) {
    let until: string | null = null;
    if (/until (tomorrow'?s?|the next) (market )?open/.test(s)) {
      const today = todaySession(sessions, at);
      const nxt = today ? (times(today).openAt > at ? today : sessionAfter(sessions, today.date)) : null;
      // "tomorrow" = the session after the ET date of receipt
      const t = sessionAfter(sessions, etDate(at));
      until = (t ? times(t).openAt : nxt ? times(nxt).openAt : null)?.toISOString() ?? null;
      if (!until) return { error: "AMBIGUOUS: no next session in calendar" };
    } else if (/\buntil\b/.test(s)) {
      return { error: "AMBIGUOUS: pause end time not recognised; give a session (e.g. tomorrow's open)" };
    }
    return [{ type: "pause", until }];
  }

  // Cap: "keep each company below five percent", "limit each stock to 7%"
  const capRe = new RegExp(String.raw`\b(below|under|less than|at most|no more than|max(?:imum)?(?: of)?|to|up to|cap(?:ped)? at|limit(?:ed)? to|within)\s+${NUM}\s*(%|percent|per cent)`);
  const cap = s.match(capRe);
  if (cap && /\b(each|any|single|per|every|one)\b.*\b(company|stock|position|name|holding|share)|\b(position|concentration|exposure|stock) (limit|cap)|\bcap\b/.test(s)) {
    const v = toNum(cap[2]) / 100;
    const strict = /^(below|under|less than)$/.test(cap[1]);
    if (!(v > 0)) return { error: "INVALID: cap must be positive" };
    if (v > 0.1) return { error: "INVALID: cap above the 10% assignment ceiling" };
    return [{ type: "cap", value: v, strict }];
  }
  if (/%|percent/.test(s) && /\b(company|stock|position|cap|limit)\b/.test(s)) return { error: "AMBIGUOUS: percentage instruction not understood" };

  // Cash reserve: "Keep $5,000 in cash", "minimum cash 5000"
  const cash = s.match(/\b(?:keep|hold|maintain|minimum|at least|reserve)\b[^$\d]*\$?\s?([\d,]+(?:\.\d+)?)\s*(k|thousand)?\b[^.]*\bcash\b|\bcash\b[^$\d]*(?:of|at|to|at least)?\s*\$?\s?([\d,]+(?:\.\d+)?)\s*(k|thousand)?/);
  if (cash && /\bcash\b/.test(s)) {
    const raw = (cash[1] ?? cash[3]).replace(/,/g, "");
    const mult = (cash[2] ?? cash[4]) ? 1000 : 1;
    const usd = Number(raw) * mult;
    if (!(usd > 0)) return { error: "INVALID: cash reserve must be positive" };
    if (usd >= 100000) return { error: "INVALID: reserve would exhaust the portfolio" };
    return [{ type: "reserve", usd }];
  }

  // Max holding: "Hold for at most two trading days", "sell within 2 days"
  const hold = s.match(new RegExp(String.raw`\b(?:hold|holding|sell|exit|close)\b.*?\b(?:at most|no more than|max(?:imum)?(?: of)?|within|for|up to|than)\s+${NUM}\s+(?:trading\s+)?(?:days?|sessions?)`));
  if (hold) {
    const n = toNum(hold[1]);
    if (!Number.isInteger(n) || n < 1) return { error: "INVALID: holding period must be a whole number of sessions >= 1" };
    if (n > 3) return { error: "INVALID: holding period above the 3-session assignment ceiling" };
    return [{ type: "maxHold", sessions: n }];
  }

  // Narrower hours: "only trade between 10:00 and 15:00 ET"
  const win = s.match(/\bbetween (\d{1,2}):(\d{2}) and (\d{1,2}):(\d{2}) (et|eastern|new york)\b/);
  if (win) {
    const start = `${win[1].padStart(2, "0")}:${win[2]}`, end = `${win[3].padStart(2, "0")}:${win[4]}`;
    if (start >= end) return { error: "INVALID: window start must be before end" };
    return [{ type: "window", start, end }];
  }
  if (/\bbetween\b.*\b(am|pm|\d{1,2}:\d{2})\b/.test(s)) return { error: "AMBIGUOUS: trading hours need an explicit ET time zone" };

  return null;
}

export function parseInstruction(body: string, receivedAt: Date, sessions: Session[]): ParseResult {
  const text = normalizeBody(body);
  const effectiveAt = receivedAt.toISOString();
  const clauses = text.split(/(?<=[.!?;])\s+|\n+/).map((c) => c.trim()).filter(Boolean);
  const changes: Change[] = [];
  const problems: string[] = [];
  for (const c of clauses) {
    if (GREETING.test(c)) continue;
    const r = parseClause(c, receivedAt, sessions);
    if (r === null) {
      if (INSTRUCTION_HINT.test(c)) problems.push(`AMBIGUOUS: "${c.slice(0, 80)}" not understood`);
      continue;
    }
    if ("error" in r) problems.push(r.error);
    else changes.push(...r);
  }
  if (problems.some((p) => p.startsWith("INVALID")))
    return { classification: "invalid", changes: [], reason: problems.join("; "), effectiveAt };
  if (problems.length)
    return { classification: "ambiguous", changes: [], reason: problems.join("; "), effectiveAt };
  if (!changes.length) return { classification: "informational", changes: [], reason: "no instruction found", effectiveAt };
  return { classification: "applied", changes, reason: changes.map(describe).join("; "), effectiveAt };
}

export function describe(c: Change): string {
  switch (c.type) {
    case "cap": return `Stock limit ${c.strict ? "below" : "at most"} ${(c.value * 100).toFixed(c.value * 100 % 1 ? 1 : 0)}%`;
    case "reserve": return `Cash reserve at least $${c.usd.toLocaleString("en-US")}`;
    case "maxHold": return `Hold at most ${c.sessions} trading session${c.sessions > 1 ? "s" : ""}`;
    case "blockSymbol": return `No new buys in ${c.symbol}${c.until ? ` until ${c.until}` : ""}`;
    case "unblockSymbol": return `${c.symbol} allowed again`;
    case "pause": return `New purchases paused${c.until ? ` until ${c.until}` : ""}`;
    case "resume": return "New purchases resumed";
    case "window": return `Entries only ${c.start}–${c.end} ET`;
  }
}

/** Apply changes to rules; returns new rules and a human diff. Never exceeds the assignment ceiling. */
export function applyChanges(prev: Rules, changes: Change[]): { rules: Rules; diff: { field: string; from: unknown; to: unknown; text: string }[] } {
  const r: Rules = structuredClone(prev);
  const diff: { field: string; from: unknown; to: unknown; text: string }[] = [];
  for (const c of changes) {
    switch (c.type) {
      case "cap": {
        const v = Math.min(c.value, DEFAULT_RULES.cap);
        diff.push({ field: "cap", from: `${prev.cap * 100}%`, to: `${v * 100}%`, text: `Stock limit changed from ${+(r.cap * 100).toFixed(2)}% to ${c.strict ? "below " : ""}${+(v * 100).toFixed(2)}%` });
        r.cap = v; r.capStrict = c.strict; break;
      }
      case "reserve":
        diff.push({ field: "cashReserveUsd", from: r.cashReserveUsd, to: c.usd, text: `Cash reserve changed from $${r.cashReserveUsd} to $${c.usd}` });
        r.cashReserveUsd = c.usd; break;
      case "maxHold": {
        const n = Math.min(c.sessions, DEFAULT_RULES.maxHoldSessions);
        diff.push({ field: "maxHoldSessions", from: r.maxHoldSessions, to: n, text: `Maximum holding changed from ${r.maxHoldSessions} to ${n} sessions` });
        r.maxHoldSessions = n; break;
      }
      case "blockSymbol":
        r.blockedSymbols = [...r.blockedSymbols.filter((b) => b.symbol !== c.symbol), { symbol: c.symbol, until: c.until }];
        diff.push({ field: "blockedSymbols", from: null, to: c.symbol, text: describe(c) }); break;
      case "unblockSymbol":
        r.blockedSymbols = r.blockedSymbols.filter((b) => b.symbol !== c.symbol);
        diff.push({ field: "blockedSymbols", from: c.symbol, to: null, text: describe(c) }); break;
      case "pause":
        diff.push({ field: "entriesPausedUntil", from: r.entriesPausedUntil, to: c.until ?? "indefinite", text: describe(c) });
        r.entriesPausedUntil = c.until ?? "9999-12-31T00:00:00.000Z"; break;
      case "resume":
        diff.push({ field: "entriesPausedUntil", from: r.entriesPausedUntil, to: null, text: describe(c) });
        r.entriesPausedUntil = null; break;
      case "window":
        diff.push({ field: "entryWindowEt", from: r.entryWindowEt, to: c, text: describe(c) });
        r.entryWindowEt = { start: c.start, end: c.end }; break;
    }
  }
  return { rules: r, diff };
}

/** Is a symbol blocked / are entries paused at `at`? */
export function entryBlockedBy(rules: Rules, symbol: string, at: Date): string | null {
  if (rules.entriesPausedUntil && new Date(rules.entriesPausedUntil) > at) return "POLICY_PAUSE";
  const b = rules.blockedSymbols.find((x) => x.symbol === symbol && (!x.until || new Date(x.until) > at));
  return b ? `POLICY_SYMBOL_BLOCK:${symbol}` : null;
}
