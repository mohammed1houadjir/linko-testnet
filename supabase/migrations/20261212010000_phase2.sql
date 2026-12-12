-- ترحيل المرحلة الثانية: مهام الحوسبة والعقد والنتائج والمستحقات
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل المرحلة الأولى

-- أعمدة السمعة والمستحقات على المستخدم
alter table users add column if not exists reputation numeric(10, 2) not null default 100;
alter table users add column if not exists pending_balance numeric(20, 7) not null default 0 check (pending_balance >= 0);
alter table users add column if not exists total_earned numeric(20, 7) not null default 0 check (total_earned >= 0);
alter table users add column if not exists wallet_address text;

-- مهام طالب الحوسبة المرتبطة بدفع U2A
create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  requester_uid text not null references users (pi_uid),
  task_type text not null check (task_type in ('word_count', 'sha256_lines', 'image_resize')),
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'running', 'completed', 'failed', 'cancelled')),
  price numeric(20, 7) not null check (price > 0),
  payment_id text references payments_in (payment_id),
  input_meta jsonb not null default '{}'::jsonb,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists jobs_requester_idx on jobs (requester_uid, created_at desc);
create index if not exists jobs_status_idx on jobs (status);

-- القطع المصغرة الحتمية من المهمة
create table if not exists micro_jobs (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs (id) on delete cascade,
  seq integer not null check (seq >= 0),
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'assigned', 'tiebreak', 'accepted', 'failed')),
  accepted_hash text,
  accepted_result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, seq)
);
create index if not exists micro_jobs_status_idx on micro_jobs (status, created_at);
create index if not exists micro_jobs_job_idx on micro_jobs (job_id, seq);

-- عقد العمال المسجلة
create table if not exists nodes (
  id uuid primary key default gen_random_uuid(),
  pi_uid text not null references users (pi_uid),
  label text not null default 'worker',
  status text not null default 'online' check (status in ('online', 'offline')),
  tasks_done integer not null default 0 check (tasks_done >= 0),
  tasks_failed integer not null default 0 check (tasks_failed >= 0),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (pi_uid)
);

-- إسناد قطعة لعامل مع مهلة انتهاء وإعادة إدراج
create table if not exists assignments (
  id uuid primary key default gen_random_uuid(),
  micro_job_id uuid not null references micro_jobs (id) on delete cascade,
  worker_uid text not null references users (pi_uid),
  status text not null default 'leased'
    check (status in ('leased', 'submitted', 'expired')),
  leased_at timestamptz not null default now(),
  expires_at timestamptz not null,
  submitted_at timestamptz,
  unique (micro_job_id, worker_uid)
);
create index if not exists assignments_worker_idx on assignments (worker_uid, status);
create index if not exists assignments_expiry_idx on assignments (status, expires_at);

-- نتائج العمال مع بصمة SHA-256، فريدة لكل إسناد لضمان عدم التكرار
create table if not exists results (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null unique references assignments (id) on delete cascade,
  micro_job_id uuid not null references micro_jobs (id) on delete cascade,
  worker_uid text not null references users (pi_uid),
  result jsonb not null,
  result_hash text not null check (result_hash ~ '^[a-f0-9]{64}$'),
  verdict text not null default 'pending'
    check (verdict in ('pending', 'accepted', 'rejected')),
  reward numeric(20, 7) not null default 0 check (reward >= 0),
  created_at timestamptz not null default now()
);
create index if not exists results_micro_idx on results (micro_job_id);
create index if not exists results_worker_idx on results (worker_uid, created_at desc);

-- دفعات A2U المجموعة للعمال
create table if not exists payouts (
  id uuid primary key default gen_random_uuid(),
  pi_uid text not null references users (pi_uid),
  amount numeric(20, 7) not null check (amount > 0),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  pi_payment_id text unique,
  txid text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists payouts_user_idx on payouts (pi_uid, created_at desc);

-- تفعيل RLS على كل الجداول الجديدة؛ الخادم يتصل مباشرة ويتجاوزها، ولا وصول عام
alter table jobs enable row level security;
alter table micro_jobs enable row level security;
alter table nodes enable row level security;
alter table assignments enable row level security;
alter table results enable row level security;
alter table payouts enable row level security;
