# Learning & Adaptation

## Feedback loop
News story → event → research memo (Gemini) → source-weighted score → risk approval → order and fills → position closed → **source review** → **new source version** → later decisions use the new weight.

Learning happens in exactly one place: `closeCycle()` in `src/lib/engine.ts`. It runs once per confirmed closed cycle, inside a database transaction, and the "closed exactly once" guard prevents a second review. The dashboard **reads** the records it writes and never writes any itself.

## Production formula (unchanged)
`src/lib/learning.ts`:
- reward = 1 if net P&L > 0, 0 if < 0, 0.5 if flat.
- new weight = clamp((8 × initial weight + sum of rewards including this one) ÷ (8 + number of outcomes), 0.25, 0.98), rounded to 4 decimals.
- score = (materiality + directness + timing) ÷ 6 × source weight; the entry threshold is 0.65.
- Worked example: starting from 0.75, three losses give 0.6667, 0.6000, 0.5455. This is a regression test in `tests/learn.test.ts`.

The language model is never retrained. "Learning" means a source's weight in the scoring rule changes.

## Attribution (known limitation)
Each cycle's primary story carries a `source_id`. Today every stored story has `source_id = alpaca:benzinga`, whatever its publisher. SEC EDGAR and issuer releases are seeded sources with no ingest adapter. In practice, learning therefore moves one shared weight. Per-publisher attribution would need a change to ingestion, which is out of scope.

`source_versions` and `source_reviews` have no `env` column. The dashboard scopes reviews through `cycles.env`. Initial prior rows are shared seed data.

## What the page computes (read-only, `src/lib/learn/analytics.ts`)
- **Status:** awaiting first closed trade / learning recorded, awaiting later decisions / learning active / requires attention (a failed health check) / pilot complete. Zero outcomes is never a failure.
- **Counterfactual:** each decision's stored memo is scored with the source's initial weight and with the weight recorded at decision time. Checks that stop a memo before the threshold (fabricated evidence or numbers, ticker conflict, model skip, not positive, weak signal) mean weight cannot be decisive. A below-threshold memo whose horizon exceeds one session can't be resolved, because remaining sessions were not stored, so it is classed "insufficient evidence". Technical failures are a separate category. No model is re-run and no later weight is used.
- **Health:** one review per closed cycle; a version for every review; continuity (each review's prior weight equals the previous weight); the formula replayed from recorded rewards; decisions referencing the source version current at their time.
- **Evidence strength** (display only): prior influence 8/(8+n) and outcome influence n/(8+n). The win-rate interval is Wilson 95% on wins/(wins+losses), with flats excluded and reported.

## Shadow features (no effect on trading)
- **Skipped opportunities:** unavailable. There is no approved historical-price source. The intended method is a reference price at the first available bar after the decision, the memo's horizon in trading sessions, and technical failures excluded. Results would be labelled hypothetical moves, never profits.
- **Sector view:** unavailable. No verified sector data is stored, and sectors are not guessed.
- **Magnitude-aware reward:** `magnitudeReward()` = 0.5 + 0.5·tanh(net return ÷ scale), bounded 0..1. It stays unconfigured until a scale is approved, because no existing risk parameter defines one.
- **Adaptive vs original:** eligibility counts over the same scored population, with exclusions shown. No P&L is inferred.

## Simulator
`src/components/LearningSimulator.tsx` runs in the browser using the production functions. It starts from the real initial prior plus recorded rewards. It never makes a network call or writes anything.

## Cost and safety
No model calls, no new API keys, no new tables or migrations, no cron jobs. The page makes a bounded set of read queries (decisions limited to 2,000 rows, reviews to 500). If a query fails, the page shows "Learning data is unavailable" and nothing else is affected. Opening, refreshing or filtering the page triggers no ingestion, research, orders, mail or weight changes: the routes only read.

## Verify manually
1. In `/review/learning`, pick a cycle in "The feedback loop" and follow each stage link.
2. When a cycle closes, check that `source_reviews` has one row for it and a `source_versions` row with the same `cycle_id`.
3. On a later decision, check that "How learning influenced this decision" shows the new version.

## Disable or roll back
Remove the "Learning" nav entry in `src/components/Shell.tsx`, or revert the feature commit. No data needs to be migrated or deleted.
