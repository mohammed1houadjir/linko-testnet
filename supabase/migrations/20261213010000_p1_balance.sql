-- ترحيل المرحلة P1 من linko الموحد: رصيد مدفوع مسبقًا واحد وسجل حركاته
-- يُشغّل مرة واحدة في Supabase SQL Editor بعد ترحيلات المراحل السابقة

-- رصيد المستخدم الموحد الذي تُشحن قيمته بدفعات U2A حقيقية
create table if not exists prepaid_balances (
  pi_uid text primary key references users (pi_uid),
  balance numeric(20, 7) not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

-- سجل حركات الرصيد: كل شحن مقيد مرة واحدة فقط بمفتاح دفعته الفريد
create table if not exists balance_ledger (
  id uuid primary key default gen_random_uuid(),
  pi_uid text not null references users (pi_uid),
  kind text not null check (kind in ('topup', 'debit', 'refund', 'adjustment')),
  amount numeric(20, 7) not null check (amount <> 0),
  balance_after numeric(20, 7),
  payment_id text unique references payments_in (payment_id),
  reference text,
  created_at timestamptz not null default now()
);
create index if not exists balance_ledger_user_idx
  on balance_ledger (pi_uid, created_at desc);

-- لا وصول عام؛ الخادم يتصل مباشرة ويتجاوز RLS
alter table prepaid_balances enable row level security;
alter table balance_ledger enable row level security;
