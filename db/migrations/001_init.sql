-- Anchorline pilot schema. Append-only facts; corrections append events.
-- All money is numeric(18,4) USD; all instants timestamptz (UTC).

create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());

-- Control plane -------------------------------------------------------------
create table if not exists control (
  env text primary key,                       -- production | preview | replay | test
  entries_enabled boolean not null default false,
  stop_reason text,                           -- set by stop criterion; requires documented review to clear
  account_fingerprint text,                   -- Alpaca account_number pinned at activation
  updated_at timestamptz not null default now()
);

create table if not exists leases (
  name text primary key,
  holder text,
  until timestamptz not null default 'epoch'
);

create table if not exists job_state (
  env text not null,
  name text not null,                         -- reconcile | exits | inbox | news | research | entries | report | snapshot
  last_attempt timestamptz,
  last_success timestamptz,
  last_error text,
  cursor text,
  attempts int not null default 0,
  primary key (env, name)
);

create table if not exists runs (
  id bigserial primary key,
  env text not null,
  session_date date,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',     -- running | ok | partial | failed
  steps jsonb not null default '[]'
);
create index if not exists runs_env_started on runs(env, started_at desc);

create table if not exists incidents (
  id bigserial primary key,
  env text not null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  severity text not null,                     -- critical | high | low
  kind text not null,
  detail text not null,
  dedupe_key text,
  unique (env, dedupe_key)
);

create table if not exists usage (
  id bigserial primary key,
  env text not null,
  at timestamptz not null default now(),
  session_date date,
  run_id bigint,
  item text,
  provider text not null,
  model text,
  tokens_in int, tokens_out int, cached_units int,
  retries int not null default 0,
  latency_ms int,
  price_version text,
  free_tier boolean,
  est_cost_usd numeric(18,6),                 -- null = unknown
  ok boolean not null
);

-- Evidence -----------------------------------------------------------------
create table if not exists sources (
  id text primary key,                        -- e.g. sec:edgar, alpaca:benzinga
  kind text not null,                         -- sec | issuer | reporting | aggregator
  publisher text not null,
  initial_weight numeric(6,4) not null
);

create table if not exists source_versions (
  id bigserial primary key,
  source_id text not null references sources(id),
  event_class text not null default 'all',
  weight numeric(6,4) not null,
  n int not null default 0,                   -- scored outcomes so far
  prior_version bigint references source_versions(id),
  cycle_id bigint,                            -- closure that produced this version (null = initial)
  created_at timestamptz not null default now(),
  note text
);
create index if not exists sv_source on source_versions(source_id, event_class, id desc);

create table if not exists stories (
  id bigserial primary key,
  env text not null,
  provider text not null,
  provider_id text,
  canonical_hash text not null,
  url text not null,
  publisher text not null,
  source_id text not null references sources(id),
  title text not null,
  excerpt text not null,
  symbols text[] not null,
  published_at timestamptz not null,
  discovered_at timestamptz not null default now(),
  unique (env, canonical_hash)
);

create table if not exists events (
  id bigserial primary key,
  env text not null,
  ticker text not null,
  fingerprint text not null,
  primary_story_id bigint not null references stories(id),
  created_at timestamptz not null default now(),
  status text not null default 'new',         -- new | evaluated | duplicate | failed
  unique (env, fingerprint)
);

create table if not exists event_stories (
  event_id bigint not null references events(id),
  story_id bigint not null references stories(id),
  primary key (event_id, story_id)
);

-- Policy -------------------------------------------------------------------
create table if not exists messages (
  id bigserial primary key,
  env text not null,
  mailbox text not null,
  uidvalidity bigint not null,
  uid bigint not null,
  message_id text,
  from_addr text,
  subject_hash text,
  body_hash text,
  received_at timestamptz,                    -- trusted: IMAP INTERNALDATE
  detected_at timestamptz not null default now(),
  auth_verdict text not null,                 -- trusted | untrusted | self_test
  classification text not null,               -- unauthorized | informational | duplicate | ambiguous | unsupported | invalid | scheduled | applied | superseded | self_test
  reason text not null,
  parser_version text not null,
  normalized_text text,                       -- only for trusted authorized messages (policy evidence)
  unique (env, mailbox, uidvalidity, uid)
);

create table if not exists policies (
  id bigserial primary key,
  env text not null,
  version int not null,
  parent_id bigint references policies(id),
  message_id bigint references messages(id),
  received_at timestamptz,
  effective_at timestamptz not null,
  applied_at timestamptz not null default now(),
  rules jsonb not null,
  diff jsonb not null,
  status text not null default 'active',      -- active | superseded
  unique (env, version)
);

-- Decisions and risk ---------------------------------------------------------
create table if not exists decisions (
  id bigserial primary key,
  env text not null,
  event_id bigint not null references events(id),
  run_id bigint,
  policy_id bigint references policies(id),
  model text, prompt_version text,
  source_weight numeric(6,4),
  source_version_id bigint references source_versions(id),
  memo jsonb,                                 -- frozen model output after validation
  score numeric(6,4),
  action text not null,                       -- consider | skip
  skip_code text,
  reason text not null,                       -- frozen, never rewritten
  created_at timestamptz not null default now(),
  unique (env, event_id)
);

create table if not exists risk_checks (
  id bigserial primary key,
  decision_id bigint not null references decisions(id),
  policy_id bigint references policies(id),
  inputs jsonb not null,                      -- account snapshot, quote, commitments
  arithmetic jsonb not null,                  -- every intermediate number
  approved_usd numeric(18,4),
  approved_qty int,
  limit_price numeric(18,4),
  expires_at timestamptz,
  refusal text,                               -- binding constraint when rejected
  created_at timestamptz not null default now()
);

create table if not exists cycles (
  id bigserial primary key,
  env text not null,
  account text not null,
  symbol text not null,
  decision_id bigint not null references decisions(id),
  first_fill_at timestamptz,
  first_fill_session date,
  deadline_at timestamptz,
  state text not null default 'pending',      -- pending | open | exiting | closed | void
  closed_at timestamptz,
  realized_pnl numeric(18,4),
  exit_cause text,
  created_at timestamptz not null default now()
);
create unique index if not exists one_active_cycle on cycles(env, account, symbol) where state in ('pending','open','exiting');

create table if not exists intents (
  id bigserial primary key,
  env text not null,
  cycle_id bigint not null references cycles(id),
  risk_check_id bigint references risk_checks(id),
  leg text not null,                          -- entry | exit | trim
  attempt int not null default 1,
  client_order_id text not null unique,
  side text not null,
  qty int not null,
  limit_price numeric(18,4),
  order_type text not null,
  reason text not null,
  reserved_usd numeric(18,4) not null default 0,
  policy_version int,
  status text not null default 'approved',    -- approved | submitted | unknown | working | terminal | invalidated
  created_at timestamptz not null default now()
);
create unique index if not exists one_entry_per_cycle on intents(cycle_id, leg, attempt);

create table if not exists broker_orders (
  id text primary key,                        -- Alpaca order id
  env text not null,
  intent_id bigint references intents(id),
  client_order_id text not null,
  symbol text not null,
  side text not null,
  qty numeric(18,4) not null,
  filled_qty numeric(18,4) not null default 0,
  filled_avg_price numeric(18,4),
  status text not null,
  limit_price numeric(18,4),
  submitted_at timestamptz,
  updated_at timestamptz,
  raw jsonb not null
);

create table if not exists order_events (
  id bigserial primary key,
  order_id text not null references broker_orders(id),
  status text not null,
  observed_at timestamptz not null default now(),
  raw jsonb
);

create table if not exists fills (
  id text primary key,                        -- Alpaca activity id (unique execution)
  env text not null,
  order_id text not null,
  cycle_id bigint references cycles(id),
  symbol text not null,
  side text not null,
  qty numeric(18,4) not null,
  price numeric(18,4) not null,
  transacted_at timestamptz not null,
  observed_at timestamptz not null default now()
);

create table if not exists source_reviews (
  id bigserial primary key,
  cycle_id bigint not null unique references cycles(id),
  source_id text not null references sources(id),
  prior_weight numeric(6,4) not null,
  new_weight numeric(6,4) not null,
  n_after int not null,
  reward numeric(4,2) not null,
  net_pnl numeric(18,4) not null,
  exit_cause text,
  confounders text,
  created_at timestamptz not null default now()
);

-- Snapshots and reports ------------------------------------------------------
create table if not exists snapshots (
  id bigserial primary key,
  env text not null,
  account text not null,
  observed_at timestamptz not null default now(),
  equity numeric(18,4) not null,
  cash numeric(18,4) not null,
  long_value numeric(18,4) not null,
  positions jsonb not null,
  kind text not null default 'tick'           -- tick | cutoff | close
);
create index if not exists snapshots_env_at on snapshots(env, observed_at);

create table if not exists reports (
  id bigserial primary key,
  env text not null,
  session_date date not null,
  type text not null,                         -- preopen | final
  recipient text not null,
  cutoff_from timestamptz not null,
  cutoff_to timestamptz not null,
  subject text not null,
  message_id text not null unique,
  body_text text not null,
  body_html text not null,
  snapshot jsonb not null,
  status text not null default 'queued',      -- queued | accepted | confirmed | failed
  late boolean not null default false,
  created_at timestamptz not null default now(),
  unique (env, session_date, type, recipient)
);

create table if not exists report_items (
  report_id bigint not null references reports(id),
  cycle_id bigint references cycles(id),
  decision_id bigint references decisions(id),
  fill_id text references fills(id)
);

create table if not exists delivery_attempts (
  id bigserial primary key,
  report_id bigint not null references reports(id),
  at timestamptz not null default now(),
  outcome text not null,                      -- accepted | transient | permanent | confirmed_in_sent
  smtp_response text
);

-- Access ------------------------------------------------------------------
create table if not exists users (
  id bigserial primary key,
  username text not null unique,
  password_hash text not null,
  role text not null,                         -- reviewer | owner | family
  family_id int,
  created_at timestamptz not null default now()
);

create table if not exists allocations (
  family_id int not null,
  share numeric(10,8),                        -- null = awaiting confirmation
  effective_from timestamptz not null,
  confirmed boolean not null default false,
  primary key (family_id, effective_from)
);

create table if not exists login_attempts (
  username text not null,
  at timestamptz not null default now(),
  ok boolean not null
);

create table if not exists access_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id bigint,
  path text not null
);

insert into sources(id, kind, publisher, initial_weight) values
  ('sec:edgar', 'sec', 'SEC EDGAR', 0.95),
  ('issuer:wire', 'issuer', 'Issuer press release', 0.90),
  ('alpaca:benzinga', 'reporting', 'Benzinga via Alpaca', 0.75)
on conflict do nothing;

insert into source_versions(source_id, weight, n, note)
select id, initial_weight, 0, 'initial prior' from sources s
where not exists (select 1 from source_versions v where v.source_id = s.id);
