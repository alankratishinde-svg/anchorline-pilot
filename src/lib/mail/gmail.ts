// Gmail IMAP (993 TLS) + SMTP (587 STARTTLS) using GMAIL_USER / GMAIL_APP_PASSWORD.
import "server-only";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { simpleParser } from "mailparser";
import { need, externalWritesAllowed } from "../config";

export type Incoming = { uidvalidity: bigint; uid: number; messageId: string | null; from: string | undefined; authResults: string[]; internalDate: Date; subject: string; text: string };

function imap() {
  return new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user: need("GMAIL_USER"), pass: need("GMAIL_APP_PASSWORD") },
    logger: false, socketTimeout: 12000, greetingTimeout: 6000, connectionTimeout: 6000,
  });
}

/** Log out politely, but never leave the socket open if Gmail is slow to answer. */
export async function closeImap(c: ImapFlow) {
  await Promise.race([c.logout().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  c.close();
}

/** Fetch INBOX messages with UID > afterUid, at most `max`. */
export async function fetchInbox(afterUid: number, max = 10, since?: Date): Promise<{ uidvalidity: bigint; messages: Incoming[] }> {
  const c = imap();
  await c.connect();
  try {
    const box = await c.mailboxOpen("INBOX", { readOnly: true });
    const out: Incoming[] = [];
    if (afterUid === 0 && since) {
      // First scan: start at mail received since the pilot window, not the whole mailbox.
      const uids = await c.search({ since }, { uid: true });
      if (!uids || !uids.length) return { uidvalidity: BigInt(box.uidValidity), messages: [] };
      afterUid = Math.min(...uids) - 1;
    }
    // Pick the UIDs first and fetch exactly those: breaking out of a running FETCH left sockets open,
    // and Gmail then refused new logins ("Too many simultaneous connections").
    const found = await c.search({ uid: `${afterUid + 1}:*` }, { uid: true });
    const uids = (found || []).filter((u) => u > afterUid).sort((a, b) => a - b).slice(0, max);
    if (!uids.length) return { uidvalidity: BigInt(box.uidValidity), messages: [] };
    for await (const m of c.fetch(uids.join(","), { uid: true, source: true, internalDate: true }, { uid: true })) {
      const parsed = await simpleParser(m.source as Buffer);
      const ar = parsed.headerLines.filter((h) => h.key === "authentication-results").map((h) => h.line.replace(/^authentication-results:\s*/i, ""));
      out.push({
        uidvalidity: BigInt(box.uidValidity), uid: m.uid, messageId: parsed.messageId ?? null,
        from: parsed.headers.get("from") ? (parsed.headerLines.find((h) => h.key === "from")?.line.replace(/^from:\s*/i, "")) : undefined,
        authResults: ar, internalDate: m.internalDate instanceof Date ? m.internalDate : new Date(m.internalDate as unknown as string), subject: parsed.subject ?? "", text: parsed.text ?? "",
      });
    }
    return { uidvalidity: BigInt(box.uidValidity), messages: out };
  } finally {
    await closeImap(c);
  }
}

/** Was a message with this Message-ID already saved to Sent? (Gmail stores SMTP-sent mail there.) */
export async function inSent(messageId: string): Promise<boolean> {
  const c = imap();
  await c.connect();
  try {
    await c.mailboxOpen("[Gmail]/Sent Mail", { readOnly: true });
    const r = await c.search({ header: { "message-id": messageId } }, { uid: true });
    return Array.isArray(r) && r.length > 0;
  } finally {
    await closeImap(c);
  }
}

export async function send(o: { to: string; subject: string; text: string; html: string; messageId: string }): Promise<{ accepted: boolean; response: string }> {
  if (!externalWritesAllowed()) throw new Error("external writes disabled in this environment");
  const t = nodemailer.createTransport({
    host: "smtp.gmail.com", port: 587, secure: false, requireTLS: true,
    auth: { user: need("GMAIL_USER"), pass: need("GMAIL_APP_PASSWORD") },
    connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 10000,
    tls: { rejectUnauthorized: true },
  });
  const info = await t.sendMail({ from: need("GMAIL_USER"), to: o.to, subject: o.subject, text: o.text, html: o.html, messageId: o.messageId });
  return { accepted: info.accepted.length > 0 && info.rejected.length === 0, response: String(info.response).slice(0, 200) };
}
