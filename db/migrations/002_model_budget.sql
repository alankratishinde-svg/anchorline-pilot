-- 002: durable model-call budget and per-request attempt ledger. Additive only.
-- Rollback (keeps all usage history):
--   alter table usage drop column if exists attempt_id;
--   alter table events drop column if exists status_reason, drop column if exists status_at, drop column if exists tech_failures;
--   drop table if exists model_attempts; drop table if exists model_budget;
-- (Dropping model_attempts loses the per-attempt detail recorded after this migration; export it first.)

create table if not exists model_budget (
  scope text primary key,                 -- env:provider, e.g. production:gemini. Lock row for reservations.
  cooldown_until timestamptz,             -- provider 429 back-off (Retry-After)
  cooldown_reason text,
  updated_at timestamptz not null default now()
);

create table if not exists model_attempts (
  id uuid primary key,                    -- stable id generated before dispatch
  scope text not null references model_budget(scope),
  env text not null,
  run_id bigint,
  event_id bigint,
  provider text not null,
  model text not null,
  prompt_version text not null,
  attempt_seq int not null,               -- 1 = first request for this event in this pass, 2 = retry/correction
  purpose text not null,                  -- analysis | correction | retry
  reserved_at timestamptz not null default now(),
  finished_at timestamptz,
  category text not null default 'reserved', -- reserved | ok | invalid_output | rate_limited | config_error | server_error | timeout | network | unknown
  http_status int,
  latency_ms int,
  tokens_in int,
  tokens_out int,
  validation text,                        -- valid | schema_invalid:<path> | integrity:<code> | null
  error_redacted text
);
create index if not exists model_attempts_scope_time on model_attempts(scope, reserved_at);
create index if not exists model_attempts_event on model_attempts(event_id);

alter table usage add column if not exists attempt_id uuid;           -- set for rows written per attempt; null = legacy row
alter table events add column if not exists status_reason text;       -- why queued/expired/ineligible/deferred
alter table events add column if not exists status_at timestamptz;
alter table events add column if not exists tech_failures int not null default 0;
