// Sender verification for policy mail. Pure.
// Trust only the TOPMOST Authentication-Results header stamped by our own
// receiving provider (Gmail: authserv-id mx.google.com). Anything below it
// could have been added by the sender.

export type AuthVerdict = { trusted: boolean; reason: string };

export function parseFrom(fromHeader: string | undefined): string | null {
  if (!fromHeader) return null;
  // Exactly one address allowed.
  const addrs = fromHeader.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  const uniq = [...new Set(addrs.map((a) => a.toLowerCase()))];
  // Display name containing a different address (spoof pattern) => reject.
  if (uniq.length !== 1) return null;
  return uniq[0];
}

/**
 * @param authResults all Authentication-Results header values, in header order (topmost first)
 */
export function verifySender(fromHeader: string | undefined, authResults: string[], allowed: string, allowedDomain: string): AuthVerdict {
  const from = parseFrom(fromHeader);
  if (!from) return { trusted: false, reason: "From header missing or has more than one address" };
  if (from !== allowed.toLowerCase()) return { trusted: false, reason: `sender ${from.replace(/^[^@]+/, "***")} is not the authorized address` };
  const top = authResults[0];
  if (!top) return { trusted: false, reason: "no Authentication-Results from receiving provider" };
  const authserv = top.split(";")[0].trim().toLowerCase();
  if (authserv !== "mx.google.com") return { trusted: false, reason: `topmost Authentication-Results not from mx.google.com (${authserv.slice(0, 40)})` };
  const t = top.toLowerCase();
  const dom = allowedDomain.toLowerCase();
  const dmarcPass = /\bdmarc=pass\b/.test(t) && new RegExp(`header\\.from=${dom.replace(/\./g, "\\.")}\\b`).test(t);
  if (dmarcPass) return { trusted: true, reason: "DMARC pass aligned to sender domain" };
  // Equivalent alignment: DKIM pass with signing domain == From domain.
  const dkimAligned = new RegExp(`\\bdkim=pass\\b[^;]*header\\.(?:i=@|d=)${dom.replace(/\./g, "\\.")}\\b`).test(t);
  if (dkimAligned) return { trusted: true, reason: "DKIM pass aligned to sender domain" };
  return { trusted: false, reason: "no aligned DMARC/DKIM pass" };
}
