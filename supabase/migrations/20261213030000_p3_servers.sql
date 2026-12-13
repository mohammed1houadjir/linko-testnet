-- ترحيل المرحلة P3 من linko الموحد: خوادم حاويات وتوظيف وقياس وفوترة
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل P2

-- سعر العقدة المعلن بالساعة إن أراد المزود؛ وإلا سعر الخطة
alter table providers add column if not exists price_per_hour_pi numeric(20, 7)
  check (price_per_hour_pi is null or price_per_hour_pi > 0);

-- خطط الخوادم وأسعارها بالساعة بـ Pi، جدول إعداد يقرأه الخادم
create table if not exists server_plans (
  id text primary key,
  cpu_cores numeric(6, 2) not null check (cpu_cores > 0),
  ram_mb integer not null check (ram_mb > 0),
  disk_gb integer not null check (disk_gb > 0),
  price_per_hour_pi numeric(20, 7) not null check (price_per_hour_pi > 0),
  active boolean not null default true
);
insert into server_plans (id, cpu_cores, ram_mb, disk_gb, price_per_hour_pi) values
  ('nano', 0.5, 512, 5, 0.05),
  ('small', 1, 1024, 10, 0.1),
  ('medium', 2, 2048, 20, 0.2),
  ('large', 4, 4096, 40, 0.4)
on conflict (id) do nothing;

-- خادم حاوية لعميل: مصدره صورة أو Dockerfile أو مستودع Git
create table if not exists servers (
  id uuid primary key default gen_random_uuid(),
  owner_pi_uid text not null references users (pi_uid),
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  source_type text not null check (source_type in ('image', 'dockerfile', 'git')),
  source_ref text not null,
  plan_id text not null references server_plans (id),
  provider_id uuid references providers (id) on delete set null,
  status text not null default 'pending_placement'
    check (status in ('pending_placement', 'placing', 'running', 'stopped', 'suspended', 'failed', 'deleted')),
  desired_state text not null default 'running' check (desired_state in ('running', 'stopped', 'deleted')),
  env_vars jsonb not null default '{}'::jsonb,
  auto_renew boolean not null default true,
  container_id text,
  restart_count integer not null default 0 check (restart_count >= 0),
  last_report_at timestamptz,
  last_logs text,
  last_metrics jsonb not null default '{}'::jsonb,
  grace_until timestamptz,
  total_billed_pi numeric(20, 7) not null default 0 check (total_billed_pi >= 0),
  downtime_credit_pi numeric(20, 7) not null default 0 check (downtime_credit_pi >= 0),
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_pi_uid, name)
);
create index if not exists servers_owner_idx on servers (owner_pi_uid, created_at desc);
create index if not exists servers_provider_idx on servers (provider_id, status);

-- أحجام دائمة؛ في P3 حجم محلي على عقدة الخادم، والتكرار عبر العقد لاحقًا بصدق
create table if not exists volumes (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references servers (id) on delete cascade,
  name text not null default 'data',
  size_gb integer not null check (size_gb > 0),
  provider_id uuid references providers (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (server_id, name)
);

-- توظيف خادم على عقدة وسجل قرارات التوظيف بانهيار الدرجة
create table if not exists placements (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references servers (id) on delete cascade,
  provider_id uuid not null references providers (id) on delete cascade,
  score numeric(10, 4) not null,
  breakdown jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'ended', 'failed')),
  reason text,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists placements_server_idx on placements (server_id, created_at desc);

create table if not exists placement_log (
  id uuid primary key default gen_random_uuid(),
  server_id uuid references servers (id) on delete set null,
  provider_id uuid references providers (id) on delete set null,
  decision text not null check (decision in ('chosen', 'rejected', 'no_candidate', 'failover', 'suspended')),
  reason text,
  score numeric(10, 4),
  breakdown jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists placement_log_created_idx on placement_log (created_at desc);

-- أحداث استخدام وإيصالات قياس موقعة من الوكيل، أساس الفوترة من الرصيد
create table if not exists usage_events (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references servers (id) on delete cascade,
  provider_id uuid references providers (id) on delete set null,
  period_seconds integer not null check (period_seconds > 0),
  charge_pi numeric(20, 7) not null check (charge_pi >= 0),
  metrics jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_server_idx on usage_events (server_id, created_at desc);

create table if not exists receipts (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references servers (id) on delete cascade,
  provider_id uuid not null references providers (id) on delete cascade,
  nonce text not null,
  signature text not null,
  period_seconds integer not null check (period_seconds > 0),
  charge_pi numeric(20, 7) not null check (charge_pi >= 0),
  created_at timestamptz not null default now(),
  unique (provider_id, nonce)
);
create index if not exists receipts_created_idx on receipts (created_at desc);

alter table server_plans enable row level security;
alter table servers enable row level security;
alter table volumes enable row level security;
alter table placements enable row level security;
alter table placement_log enable row level security;
alter table usage_events enable row level security;
alter table receipts enable row level security;
