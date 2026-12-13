-- ترحيل P4: دوال حافة WASM واستدعاءاتها ومحاولات تنفيذها على العقد

create table if not exists edge_functions (
  id uuid primary key default gen_random_uuid(),
  owner_pi_uid text not null references users (pi_uid),
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  mode text not null default 'fast' check (mode in ('fast', 'verified')),
  source_type text not null check (source_type in ('js', 'wasm')),
  source text,
  wasm bytea,
  source_hash text not null,
  fetch_allowlist jsonb not null default '[]'::jsonb,
  cpu_ms integer not null default 1000 check (cpu_ms between 50 and 5000),
  memory_mb integer not null default 64 check (memory_mb between 8 and 256),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_pi_uid, name),
  check ((source_type = 'js' and source is not null) or (source_type = 'wasm' and wasm is not null))
);

create table if not exists invocations (
  id uuid primary key default gen_random_uuid(),
  function_id uuid not null references edge_functions (id) on delete cascade,
  caller_pi_uid text not null references users (pi_uid),
  input text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'failed')),
  output text,
  output_hash text,
  charge_pi numeric(20, 7) not null default 0 check (charge_pi >= 0),
  refunded boolean not null default false,
  failure_reason text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists invocations_function_idx on invocations (function_id, created_at desc);
create index if not exists invocations_caller_idx on invocations (caller_pi_uid, created_at desc);
create index if not exists invocations_status_idx on invocations (status, created_at);

-- كل محاولة تنفيذ على عقدة واحدة؛ إيصالها الموقع هو nonce الوكيل نفسه
create table if not exists invocation_attempts (
  id uuid primary key default gen_random_uuid(),
  invocation_id uuid not null references invocations (id) on delete cascade,
  provider_id uuid not null references providers (id) on delete cascade,
  spot_check boolean not null default false,
  status text not null default 'leased'
    check (status in ('leased', 'submitted', 'accepted', 'rejected', 'timeout', 'failed')),
  output text,
  output_hash text,
  cold_start_ms numeric(12, 2),
  duration_ms numeric(12, 2),
  error text,
  leased_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (invocation_id, provider_id)
);
create index if not exists invocation_attempts_provider_idx
  on invocation_attempts (provider_id, status, leased_at);
create index if not exists invocation_attempts_invocation_idx
  on invocation_attempts (invocation_id, status);

alter table edge_functions enable row level security;
alter table invocations enable row level security;
alter table invocation_attempts enable row level security;
