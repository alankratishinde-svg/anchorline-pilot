# GTM assessment (gtm-ops-ai-strategist, three layers)

Provisional verdict: **TEST**, run as the authorized paper pilot. Reassess after real access is verified.

## Gate: Nine Checks

| # | Check | Verdict | Evidence | Owner | Action |
|---|---|---|---|---|---|
| 01 | Problem real | YES | An analyst spends 2 h before each US open (PDF). | Karthik | Measure manual intervention minutes per session (target 0). |
| 02 | Workflow repeated | YES | 5 scheduled sessions plus continuous monitoring. | Alankrati | Checkpoints in `job_state`; per-minute ticks. |
| 03 | Input available | PARTLY | Public news is available through Alpaca. Keys, inbox and broker are unverified until credentials are entered. | Alankrati | Preflight endpoint blocks activation until every check passes. |
| 04 | Output valuable | YES | Committee can inspect each round trip and each rejected risk. | Karthik | Transaction review and skipped-candidate review. |
| 05 | Impact measurable | PARTLY | Broker equity is measurable. There is no analyst return baseline. | Karthik | Report equity change vs $100,000 only. No outperformance claims. |
| 06 | Failure risk acceptable | PARTLY | Money is simulated, but assessment risk is real. | Alankrati | Uncertainty blocks entries; exits always run. |
| 07 | Judgment protected | YES by design | The model proposes; code decides. | Alankrati | See The Cut. |
| 08 | ROI | PARTLY | 5 sessions = 10 baseline analyst hours. All services are free; billed cost is unverified. | Alankrati | Cost ledger per call; cost per closure shown when closures exist. |
| 09 | Owner | PARTLY | Karthik owns policy. Alankrati owns technical exceptions. Escalation route is the alert address, not yet confirmed. | Alankrati | Confirm the alert route. |

**The Cut:** the model never authorizes an order or changes policy. Enforced by:
1. A strict output schema with no quantity, price, URL or authority field. Extra keys are rejected.
2. The model has no tools.
3. Server validation of quotes, numbers, ticker and horizon.
4. Deterministic risk sizing inside a DB transaction, with policy-version fencing.
5. A paper-only transport constant.
6. Monitored invariants: unknown orders, unexplained positions and cash.
7. Adversarial tests in `tests/`.

**Decisive check:** 07.

## Five Pre-Build Decisions

| Decision | Answer |
|---|---|
| Outcome | ✗ "The AI reads news and trades." ✓ "By 18 Dec close, the paper account shows every position opened on a checkable public news event, closed within 3 sessions, never above 10% and never with non-positive cash, and the equity change vs $100,000 is reported each session on time." |
| Baseline | 2 analyst hours per session. Historical analyst returns are unknown. |
| Workflow change | The analyst becomes an auditor: reviews all exceptions plus a sample of skips, after the fact. |
| Measurement | Primary: equity change vs $100,000 and completed cycles. Guardrails: 0 unauthorized actions, cap and exit compliance, on-time reports per eligible session. Instruments: broker records, `reports`, `incidents`. Cadence: daily. |
| Outcome kill criterion | Proposed (needs owner approval): any confirmed unauthorized order, duplicate economic order, non-positive cash, missed mandatory exit, or unresolved exposure breach after one remediation cycle. Then freeze entries, show the incident, keep exits running, and require a review before resuming. |
| Ship-blocking tests | Every Critical row in `tests/` must pass on every run. |

## Strategic checks (summary)

| # | Check | Verdict | Note |
|---|---|---|---|
| 1 | Problem validation | Pass | Pain and baseline are stated in the PDF. |
| 2 | Outcome & value | Conditional | No return baseline. |
| 3 | Stakeholders | Pass | Anand: growth view (`/owner`). Karthik: defensibility (`/review`). Families: scoped share (`/family`). |
| 4 | Process & ops | Pass | Priority order: reconcile, exits, inbox, news, research, entries, reports. |
| 5 | AI suitability | Conditional | AI only interprets language. Rules handle money. A rule-only baseline (keyword guidance-raise matcher) is **not yet built**, so the AI-vs-rules comparison on the same fixtures is pending. |
| 6 | Components | Pass | See README. |
| 7 | Reliability & risk | Conditional | Unit tests pass. Live broker and mail paths are unverified until credentials are entered. |
| 8 | Economics | Conditional | Free tiers only. Gemini daily cap 200 calls (`GEMINI_DAILY_CALL_CAP`). |
| 9 | Execution | Conditional | Owners are assigned. Blind human review of 5–10% of skips is pending. |
