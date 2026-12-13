-- ترحيل P5: تخزين مشفر من العميل بترميز محو Reed-Solomon وإثبات تخزين وإصلاح

create table if not exists buckets (
  id uuid primary key default gen_random_uuid(),
  owner_pi_uid text not null references users (pi_uid),
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{2,62}$'),
  created_at timestamptz not null default now(),
  unique (owner_pi_uid, name)
);

-- كائن مشفر AES-GCM بمفتاح العميل؛ الخادم لا يرى النص الصريح ولا المفتاح أبدًا
create table if not exists storage_objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id uuid not null references buckets (id) on delete cascade,
  owner_pi_uid text not null references users (pi_uid),
  key text not null check (char_length(key) between 1 and 512),
  content_type text not null default 'application/octet-stream',
  plain_size bigint not null check (plain_size >= 0),
  cipher_size bigint not null check (cipher_size > 0),
  iv text not null,
  data_shards integer not null default 10 check (data_shards > 0),
  parity_shards integer not null default 6 check (parity_shards >= 0),
  charge_pi numeric(20, 7) not null default 0 check (charge_pi >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bucket_id, key)
);
create index if not exists storage_objects_owner_idx
  on storage_objects (owner_pi_uid, created_at desc);

-- شظايا ترميز المحو؛ المنسق يحتفظ بنسخة أصل مشفرة في هذه المرحلة للإصلاح
create table if not exists storage_shards (
  id uuid primary key default gen_random_uuid(),
  object_id uuid not null references storage_objects (id) on delete cascade,
  shard_index integer not null check (shard_index >= 0),
  provider_id uuid references providers (id) on delete set null,
  status text not null default 'unplaced'
    check (status in ('unplaced', 'assigned', 'stored', 'lost')),
  data bytea not null,
  size_bytes integer not null check (size_bytes > 0),
  hash text not null check (hash ~ '^[a-f0-9]{64}$'),
  repairs integer not null default 0 check (repairs >= 0),
  assigned_at timestamptz,
  stored_at timestamptz,
  last_challenge_at timestamptz,
  created_at timestamptz not null default now(),
  unique (object_id, shard_index)
);
create index if not exists storage_shards_provider_idx
  on storage_shards (provider_id, status);
create index if not exists storage_shards_status_idx
  on storage_shards (status, created_at);

-- تحديات إثبات تخزين عشوائية بمقطع وnonce؛ الفشل عقوبة سمعة وإصلاح
create table if not exists storage_challenges (
  id uuid primary key default gen_random_uuid(),
  shard_id uuid not null references storage_shards (id) on delete cascade,
  provider_id uuid not null references providers (id) on delete cascade,
  nonce text not null,
  slice_offset integer not null check (slice_offset >= 0),
  slice_length integer not null check (slice_length > 0),
  expected_proof text not null,
  status text not null default 'pending'
    check (status in ('pending', 'passed', 'failed', 'expired')),
  deadline_at timestamptz not null,
  responded_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists storage_challenges_provider_idx
  on storage_challenges (provider_id, status, deadline_at);
create index if not exists storage_challenges_shard_idx
  on storage_challenges (shard_id, created_at desc);

alter table buckets enable row level security;
alter table storage_objects enable row level security;
alter table storage_shards enable row level security;
alter table storage_challenges enable row level security;
