-- ترحيل P6: حوسبة دفعية موسعة على عقد المزودين والمتصفح، وفوترة رصيد، وسجل تجاوز فشل
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل P5

-- أنواع مهام حتمية جديدة: ضغط صورة وتحويل نصي وتحويل بيانات
alter table jobs drop constraint if exists jobs_task_type_check;
alter table jobs add constraint jobs_task_type_check
  check (task_type in (
    'word_count', 'sha256_lines', 'image_resize',
    'image_compress', 'text_transform', 'data_convert'
  ));

-- فوترة المهمة من الرصيد الموحد واستردادها النسبي عند فشل قطع
alter table jobs add column if not exists billed_from_balance boolean not null default false;
alter table jobs add column if not exists refund_pi numeric(20, 7) not null default 0
  check (refund_pi >= 0);
alter table jobs add column if not exists refunded_at timestamptz;

-- إسناد قطعة لعقدة مزود خارجية أو لعامل متصفح Pi، لا كليهما
alter table assignments add column if not exists provider_id uuid
  references providers (id) on delete cascade;
alter table assignments alter column worker_uid drop not null;
create unique index if not exists assignments_micro_provider_unique
  on assignments (micro_job_id, provider_id) where provider_id is not null;
create index if not exists assignments_provider_idx
  on assignments (provider_id, status);

-- نتيجة قطعة من مزود أو عامل متصفح، بنفس التوافق والمكافأة
alter table results add column if not exists provider_id uuid
  references providers (id) on delete cascade;
alter table results alter column worker_uid drop not null;
create index if not exists results_provider_idx
  on results (provider_id, created_at desc);

-- سجل أحداث تجاوز الفشل لكل الخدمات، بيانات حقيقية فقط
create table if not exists failover_events (
  id uuid primary key default gen_random_uuid(),
  service text not null
    check (service in ('servers', 'functions', 'cdn', 'storage', 'rentals', 'compute')),
  entity_id text,
  event_type text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists failover_events_created_idx
  on failover_events (created_at desc);
create index if not exists failover_events_service_idx
  on failover_events (service, created_at desc);

alter table failover_events enable row level security;
