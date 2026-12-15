# Decision log

Newest last. Each entry: decision, evidence, owner.

## 2026-12-15 (IST)

1. **Assessment authority.** The two-page assignment PDF governs; the build specification is implementation guidance. Discrepancy: the PDF deadline is 13 Dec 2026 EoD; Alankrati confirmed a revised deadline of 16 Dec 2026 23:59 IST. The pilot window (14–18 Dec 2026) is unchanged. Owner: Alankrati.
2. **Missed session.** No system existed before 15 Dec. The 14 Dec (Mon) session was missed: no runs, no report, no trades. The dashboard shows it as missed. Nothing is back-filled. Owner: Alankrati.
3. **Activation.** Alankrati authorized bounded pilot automation on 15 Dec: Alpaca paper orders within the mandate, reading her Mesa inbox, and reports to squad_1@pg27.mesaschool.co, from tonight through the 18 Dec close, active only after automated preflight checks pass. Owner approval is not needed per trade.
4. **Stack.** Next.js 16 (App Router, TypeScript strict), Node functions on Vercel Hobby, Neon Postgres, Gmail IMAP/SMTP with an app password, cron-job.org every minute. Resend is reserved for an owner-only template self-test; it is not on the report path.
5. **Paper-only.** The trading origin is the constant `https://paper-api.alpaca.markets`, with redirects refused. There is no override variable. Broker writes and real mail run only when `APP_ENV=production`.
6. **Model role.** Gemini (free tier) gets public news excerpts only. It has no tools. Its output schema cannot carry quantities, prices or URLs. Code validates every quote verbatim, every number, the ticker, the score and the horizon. Risk sizing, policy parsing and sender checks are deterministic code.
7. **News source.** Discovery uses Alpaca's news API (Benzinga content), weighted 0.75 as established reporting. SEC EDGAR (0.95) and issuer releases (0.90) are seeded in the source table but have no ingest adapter yet. **Consequence:** at weight 0.75 only a perfect 6/6 memo clears the 0.65 threshold (0.75). Expect few entries. The threshold is not lowered to hit the 20-trade count.
8. **Sender verification.** Trust only the topmost Authentication-Results header from `mx.google.com`, with DMARC pass aligned to pg27.mesaschool.co, or DKIM pass with an aligned signing domain. Same-domain Workspace mail may not carry these results. The self-test records what Gmail stamps (redacted). If Karthik's real mail lacks them, it is quarantined as unauthorized and shown on the policy page. It is never applied silently.
9. **"Tomorrow" in instructions** means the next US session after the ET date of receipt. "Today" means the ET session of receipt, or the next session if the market has closed.
10. **Family allocation.** No family shares were supplied. Family view shows "Allocation awaiting confirmation" with a labelled 1/14 illustration. No allocation is invented.
11. **Palette.** Unbranded grayscale until Alankrati supplies colours. Gains and losses use sign, not colour.
12. **Domain note.** `anchorline-pilot.vercel.app` is another team's project. This deployment is `anchorline-pilot-sooty.vercel.app`.
13. **Proposed stop criterion (needs owner approval):** stop new entries on any of these: one confirmed unauthorized order, a duplicate economic order, non-positive cash, a missed mandatory exit, or an exposure breach still open after one remediation cycle. Exits and reconciliation keep running. Resuming needs a documented review. Implemented now: entries stop automatically on non-positive cash or an account mismatch. Unknown orders, unexplained positions and unresolved order outcomes block entries while their incident is open.
