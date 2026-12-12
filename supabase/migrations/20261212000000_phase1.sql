-- ترحيل المرحلة الأولى: مستخدمو Pi والدفعات الواردة وأحداث التدقيق

create table if not exists users (
  pi_uid text primary key,
  username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists payments_in (
  payment_id text primary key,
  pi_uid text not null references users (pi_uid),
  amount numeric(20, 7) not null check (amount > 0),
  memo text,
  purpose text not null,
  status text not null check (status in ('created', 'approved', 'completed', 'cancelled')),
  txid text,
  network text,
  raw_status jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists payments_in_pi_uid_idx on payments_in (pi_uid);
create index if not exists payments_in_status_idx on payments_in (status);
create index if not exists payments_in_created_at_idx on payments_in (created_at desc);

create table if not exists payment_events (
  id bigint generated always as identity primary key,
  payment_id text not null references payments_in (payment_id),
  event_type text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists payment_events_payment_id_idx
  on payment_events (payment_id, created_at);
