// طبقة قاعدة بيانات PostgreSQL للمرحلة الأولى

import { Pool } from "pg";
import { getServerConfig } from "./config";
import { derivePaymentStatus, type PiPaymentDto } from "./payment-logic";

let pool: Pool | null = null;

// إنشاء تجمع اتصالات واحد لكل عملية خادم
export function getPool(): Pool | null {
  const { databaseUrl } = getServerConfig();
  if (!databaseUrl) return null;
  if (!pool) {
    const isSupabase = databaseUrl.includes("supabase");
    // إزالة sslmode من الرابط حتى لا يفرض التحقق الكامل الذي يرفض شهادة مجمّع Supabase
    const connectionString = isSupabase
      ? databaseUrl.replace(/([?&])sslmode=[^&]*&?/g, "$1").replace(/[?&]$/, "")
      : databaseUrl;
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // اتصال مشفر إلى Supabase؛ شهادة المجمّع موقعة ذاتيًا فلا تُتحقق من سلسلتها
      ssl: isSupabase ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pool;
}

// إدخال المستخدم أو تحديث اسمه من نتيجة تحقق /me
export async function upsertUser(
  db: Pool,
  piUid: string,
  username: string | null,
): Promise<void> {
  await db.query(
    `insert into users (pi_uid, username)
     values ($1, $2)
     on conflict (pi_uid) do update
       set username = coalesce(excluded.username, users.username),
           updated_at = now()`,
    [piUid, username],
  );
}

// تسجيل دفع وارد بشكل آمن عند التكرار دون تخفيض حالته أبدًا
export async function recordPayment(
  db: Pool,
  payment: PiPaymentDto,
  purpose: string,
): Promise<string> {
  const status = derivePaymentStatus(payment);
  const txid = payment.transaction?.txid ?? null;
  const result = await db.query<{ status: string }>(
    `insert into payments_in
       (payment_id, pi_uid, amount, memo, purpose, status, txid, network, raw_status, completed_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb,
             case when $6 = 'completed' then now() else null end)
     on conflict (payment_id) do update set
       status = case
         when payments_in.status = 'completed' then 'completed'
         when excluded.status = 'completed' then 'completed'
         when payments_in.status = 'cancelled' then 'cancelled'
         else excluded.status
       end,
       txid = coalesce(excluded.txid, payments_in.txid),
       network = coalesce(excluded.network, payments_in.network),
       raw_status = excluded.raw_status,
       completed_at = case
         when excluded.status = 'completed'
           then coalesce(payments_in.completed_at, now())
         else payments_in.completed_at
       end,
       updated_at = now()
     returning status`,
    [
      payment.identifier,
      payment.user_uid,
      payment.amount,
      payment.memo ?? null,
      purpose,
      status,
      txid,
      payment.network ?? null,
      JSON.stringify(payment.status ?? {}),
    ],
  );
  return result.rows[0]?.status ?? status;
}

// تسجيل حدث تدقيق لدفع معين
export async function recordPaymentEvent(
  db: Pool,
  paymentId: string,
  eventType: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `insert into payment_events (payment_id, event_type, detail)
     values ($1, $2, $3::jsonb)`,
    [paymentId, eventType, JSON.stringify(detail)],
  );
}
