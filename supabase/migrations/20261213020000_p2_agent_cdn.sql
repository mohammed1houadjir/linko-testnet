-- ترحيل المرحلة P2 من linko الموحد: وكيل المزود وسجل العقد وCDN الموثق
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيل P1

-- مزودو العقد الخارجية: هوية زوج مفاتيح Ed25519، وربط اختياري بحساب Pi عبر رمز اقتران
create table if not exists providers (
  id uuid primary key default gen_random_uuid(),
  owner_pi_uid text references users (pi_uid),
  public_key text not null unique,
  label text not null default 'agent',
  region text,
  version text,
  runtimes jsonb not null default '[]'::jsonb,
  specs jsonb not null default '{}'::jsonb,
  load jsonb not null default '{}'::jsonb,
  status text not null default 'online' check (status in ('online', 'offline', 'quarantined')),
  probation boolean not null default true,
  reputation numeric(10, 2) not null default 100,
  uptime_seconds bigint not null default 0 check (uptime_seconds >= 0),
  last_announce_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists providers_owner_idx on providers (owner_pi_uid);
create index if not exists providers_status_idx on providers (status, last_announce_at desc);

-- رموز اقتران قصيرة العمر تربط وكيلًا بحساب Pi؛ يُحفظ تجزئتها فقط
create table if not exists pairing_codes (
  code_hash text primary key,
  pi_uid text not null references users (pi_uid),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- حماية إعادة التشغيل: كل nonce موقعة تُستخدم مرة واحدة لكل مزود
create table if not exists provider_nonces (
  provider_id uuid not null references providers (id) on delete cascade,
  nonce text not null,
  seen_at timestamptz not null default now(),
  primary key (provider_id, nonce)
);

-- قياسات أداء حقيقية يقيسها الوكيل على جهازه ويرسلها موقعة
create table if not exists benchmarks (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  cpu_ms numeric(12, 2),
  cpu_score numeric(12, 2),
  ram_total_mb bigint,
  ram_free_mb bigint,
  disk_mbps numeric(12, 2),
  down_mbps numeric(12, 2),
  up_mbps numeric(12, 2),
  latency_ms numeric(12, 2),
  raw jsonb not null default '{}'::jsonb,
  measured_at timestamptz not null default now()
);
create index if not exists benchmarks_provider_idx on benchmarks (provider_id, measured_at desc);

-- فحوص صحة خارجية يسجلها المنسق عند كل إعلان وقياس
create table if not exists probes (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  kind text not null,
  ok boolean not null,
  latency_ms numeric(12, 2),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists probes_provider_idx on probes (provider_id, created_at desc);

-- مواقع ثابتة: manifest موقعة بمفتاح العميل تربط المسارات ببصمات المحتوى
create table if not exists sites (
  id uuid primary key default gen_random_uuid(),
  owner_pi_uid text not null references users (pi_uid),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  manifest jsonb not null,
  manifest_signature text not null,
  client_public_key jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sites_owner_idx on sites (owner_pi_uid, created_at desc);

-- أصول معنونة بمحتواها SHA-256؛ المنسق يحتفظ بنسخة الأصل في هذه المرحلة
create table if not exists assets_cid (
  cid text primary key check (cid ~ '^[a-f0-9]{64}$'),
  size_bytes integer not null check (size_bytes >= 0),
  content_type text not null default 'application/octet-stream',
  data bytea not null,
  created_at timestamptz not null default now()
);

create table if not exists site_assets (
  site_id uuid not null references sites (id) on delete cascade,
  path text not null,
  cid text not null references assets_cid (cid),
  primary key (site_id, path)
);

-- ما خزنته كل عقدة مؤقتًا بالـCID كما أكدته إيصالات موقعة
create table if not exists cdn_cache (
  provider_id uuid not null references providers (id) on delete cascade,
  cid text not null references assets_cid (cid),
  bytes integer not null check (bytes >= 0),
  hits integer not null default 0 check (hits >= 0),
  cached_at timestamptz not null default now(),
  last_served_at timestamptz,
  primary key (provider_id, cid)
);

-- إيصالات موقعة من العقد عن التخزين المؤقت والتقديم، أساس hit rate وbandwidth
create table if not exists cdn_receipts (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  cid text not null references assets_cid (cid),
  kind text not null check (kind in ('cached', 'served')),
  bytes integer not null check (bytes >= 0),
  nonce text not null,
  signature text not null,
  created_at timestamptz not null default now(),
  unique (provider_id, nonce)
);
create index if not exists cdn_receipts_created_idx on cdn_receipts (created_at desc);

-- تقديمات المنسق الفعلية للأصول، لقياس الطلب الحقيقي
create table if not exists cdn_serves (
  id uuid primary key default gen_random_uuid(),
  site_id uuid references sites (id) on delete set null,
  cid text not null,
  bytes integer not null check (bytes >= 0),
  created_at timestamptz not null default now()
);
create index if not exists cdn_serves_created_idx on cdn_serves (created_at desc);

alter table providers enable row level security;
alter table pairing_codes enable row level security;
alter table provider_nonces enable row level security;
alter table benchmarks enable row level security;
alter table probes enable row level security;
alter table sites enable row level security;
alter table assets_cid enable row level security;
alter table site_assets enable row level security;
alter table cdn_cache enable row level security;
alter table cdn_receipts enable row level security;
alter table cdn_serves enable row level security;
