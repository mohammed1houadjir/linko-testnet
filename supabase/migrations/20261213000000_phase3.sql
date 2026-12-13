-- ترحيل المرحلة الثالثة: قدرات العقد الحقيقية وجلسات كراء السيرفرات اللامركزية
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل المرحلة الثانية

-- مواصفات حقيقية تعلنها العقدة من متصفحها؛ ما لا يتوفر يبقى null بصدق
alter table nodes add column if not exists cpu_cores integer check (cpu_cores is null or (cpu_cores > 0 and cpu_cores <= 256));
alter table nodes add column if not exists device_memory_gb numeric(8, 2) check (device_memory_gb is null or (device_memory_gb > 0 and device_memory_gb <= 1024));
alter table nodes add column if not exists connection_type text;
alter table nodes add column if not exists downlink_mbps numeric(10, 2) check (downlink_mbps is null or downlink_mbps >= 0);
alter table nodes add column if not exists rtt_ms integer check (rtt_ms is null or rtt_ms >= 0);
alter table nodes add column if not exists platform text;
alter table nodes add column if not exists capabilities jsonb not null default '{}'::jsonb;
alter table nodes add column if not exists capabilities_updated_at timestamptz;
alter table nodes add column if not exists session_uptime_seconds integer not null default 0 check (session_uptime_seconds >= 0);
alter table nodes add column if not exists disconnects integer not null default 0 check (disconnects >= 0);

-- جلسة كراء عقدة: دفع U2A محجوز عند التطبيق ويُحرر بإثبات التنفيذ أو يُسترد عند الفشل
create table if not exists rental_sessions (
  id uuid primary key default gen_random_uuid(),
  requester_uid text not null references users (pi_uid),
  worker_uid text not null references users (pi_uid),
  node_id uuid references nodes (id) on delete set null,
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'active', 'completed', 'failed', 'cancelled')),
  escrow_status text not null default 'pending'
    check (escrow_status in ('pending', 'held', 'released', 'refunded', 'partial')),
  duration_minutes integer not null check (duration_minutes between 1 and 1440),
  price_per_minute numeric(20, 7) not null check (price_per_minute > 0),
  total_price numeric(20, 7) not null check (total_price > 0),
  worker_amount numeric(20, 7) not null default 0 check (worker_amount >= 0),
  refund_amount numeric(20, 7) not null default 0 check (refund_amount >= 0),
  payment_id text references payments_in (payment_id),
  specs_snapshot jsonb not null default '{}'::jsonb,
  heartbeats integer not null default 0 check (heartbeats >= 0),
  verified_chunks integer not null default 0 check (verified_chunks >= 0),
  failure_reason text,
  started_at timestamptz,
  ends_at timestamptz,
  last_heartbeat_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_uid <> worker_uid)
);
create index if not exists rental_sessions_requester_idx on rental_sessions (requester_uid, created_at desc);
create index if not exists rental_sessions_worker_idx on rental_sessions (worker_uid, status);
create index if not exists rental_sessions_status_idx on rental_sessions (status, ends_at);
-- عقدة واحدة لا تُكرى لجلستين نشطتين في الوقت نفسه
create unique index if not exists rental_sessions_one_active_per_worker
  on rental_sessions (worker_uid) where status = 'active';

-- سجل أحداث جلسات الكراء للتدقيق
create table if not exists rental_events (
  id uuid primary key default gen_random_uuid(),
  rental_id uuid not null references rental_sessions (id) on delete cascade,
  event_type text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists rental_events_rental_idx on rental_events (rental_id, created_at);

alter table rental_sessions enable row level security;
alter table rental_events enable row level security;
