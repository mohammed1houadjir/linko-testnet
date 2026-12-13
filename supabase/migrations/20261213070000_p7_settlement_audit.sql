-- ترحيل P7: تسوية A2U واستردادات وسمعة وحجز أرباح وسجل شفافية Merkle وتقوية
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل P6

-- أعمدة تسوية الصرف: مرجع فريد يمنع الدفع المزدوج، ومحاولات وحالة مصالحة
alter table payouts add column if not exists kind text not null default 'worker_payout';
alter table payouts add column if not exists reference text;
alter table payouts add column if not exists attempts integer not null default 0 check (attempts >= 0);
alter table payouts add column if not exists last_attempt_at timestamptz;
create unique index if not exists payouts_reference_unique
  on payouts (reference) where reference is not null;
alter table payouts drop constraint if exists payouts_status_check;
alter table payouts add constraint payouts_status_check
  check (status in ('pending', 'processing', 'completed', 'failed', 'needs_reconcile', 'cancelled'));

-- فترة اختبار وحجز أرباح وسمعة للمزودين، وحجز مستحقات للمستخدمين عند العبث
alter table providers add column if not exists probation_until timestamptz;
alter table providers add column if not exists held_pi numeric(20, 7) not null default 0 check (held_pi >= 0);
alter table users add column if not exists held_balance numeric(20, 7) not null default 0 check (held_balance >= 0);

-- سجل سمعة قابل للتدقيق لكل مستخدم أو مزود
create table if not exists reputation_log (
  id uuid primary key default gen_random_uuid(),
  subject_type text not null check (subject_type in ('user', 'provider')),
  subject_id text not null,
  delta numeric(10, 2) not null check (delta <> 0),
  reputation_after numeric(10, 2) not null check (reputation_after >= 0),
  reason text not null,
  reference text,
  created_at timestamptz not null default now()
);
create index if not exists reputation_log_subject_idx
  on reputation_log (subject_type, subject_id, created_at desc);
create unique index if not exists reputation_log_reference_unique
  on reputation_log (reference) where reference is not null;

-- استردادات موحدة مرة واحدة لكل مرجع، مرتبطة بخدمتها وسببها
create table if not exists refunds (
  id uuid primary key default gen_random_uuid(),
  pi_uid text not null references users (pi_uid),
  service text not null check (service in ('servers', 'functions', 'cdn', 'storage', 'rentals', 'compute', 'sla')),
  amount_pi numeric(20, 7) not null check (amount_pi > 0),
  reason text not null,
  reference text not null unique,
  status text not null default 'completed' check (status in ('pending', 'completed', 'failed')),
  created_at timestamptz not null default now()
);
create index if not exists refunds_user_idx on refunds (pi_uid, created_at desc);

-- حجز أرباح عند فشل فحوص أو عبث، يحرر أو يصادر بقرار موثق في السجل
create table if not exists earnings_holds (
  id uuid primary key default gen_random_uuid(),
  pi_uid text not null references users (pi_uid),
  provider_id uuid references providers (id) on delete set null,
  amount_pi numeric(20, 7) not null check (amount_pi > 0),
  reason text not null,
  reference text not null unique,
  status text not null default 'held' check (status in ('held', 'released', 'forfeited')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists earnings_holds_user_idx on earnings_holds (pi_uid, status, created_at desc);

-- حقب ساعية وجذور Merkle المنشورة علنًا عبر API التدقيق
create table if not exists epochs (
  id uuid primary key default gen_random_uuid(),
  epoch_start timestamptz not null unique,
  epoch_end timestamptz not null check (epoch_end > epoch_start),
  merkle_root text not null check (merkle_root ~ '^[a-f0-9]{64}$'),
  receipt_count integer not null default 0 check (receipt_count >= 0),
  total_pi numeric(20, 7) not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists merkle_roots (
  epoch_id uuid primary key references epochs (id) on delete cascade,
  epoch_start timestamptz not null unique,
  merkle_root text not null check (merkle_root ~ '^[a-f0-9]{64}$'),
  receipt_count integer not null default 0 check (receipt_count >= 0),
  published_at timestamptz not null default now()
);

-- إيصالات الحقبة بلا معرفات شخصية خام؛ الفاعل بصمة فقط، والورقة قابلة للتحقق
create table if not exists epoch_receipts (
  id uuid primary key default gen_random_uuid(),
  epoch_id uuid not null references epochs (id) on delete cascade,
  receipt_key text not null unique,
  source text not null,
  source_id text not null,
  kind text not null,
  amount_pi numeric(20, 7) not null default 0,
  actor_hash text,
  payload jsonb not null default '{}'::jsonb,
  leaf_hash text not null check (leaf_hash ~ '^[a-f0-9]{64}$'),
  leaf_index integer not null check (leaf_index >= 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (epoch_id, leaf_index)
);
create index if not exists epoch_receipts_epoch_idx on epoch_receipts (epoch_id, leaf_index);

-- سجل تدقيق عام للأفعال الحساسة، دون أسرار أو رموز وصول أبدًا
create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_type text not null check (actor_type in ('user', 'provider', 'system')),
  actor_id text,
  action text not null,
  entity_type text,
  entity_id text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_created_idx on audit_log (created_at desc);
create index if not exists audit_log_actor_idx on audit_log (actor_type, actor_id, created_at desc);

-- بلاغات إساءة من مستخدمين مصادق عليهم، بحالة مراجعة صريحة
create table if not exists abuse_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_pi_uid text not null references users (pi_uid),
  category text not null check (category in ('mining', 'spam', 'illegal_content', 'abuse', 'other')),
  entity_type text,
  entity_id text,
  description text not null check (char_length(description) between 3 and 2000),
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists abuse_reports_status_idx on abuse_reports (status, created_at desc);
create index if not exists abuse_reports_reporter_idx on abuse_reports (reporter_pi_uid, created_at desc);

alter table reputation_log enable row level security;
alter table refunds enable row level security;
alter table earnings_holds enable row level security;
alter table epochs enable row level security;
alter table merkle_roots enable row level security;
alter table epoch_receipts enable row level security;
alter table audit_log enable row level security;
alter table abuse_reports enable row level security;
