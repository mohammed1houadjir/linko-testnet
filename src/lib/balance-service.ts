// خدمة الرصيد المدفوع مسبقًا الموحد: قيد الشحن مرة واحدة وعرض حقيقي من القاعدة

import type { Pool } from "pg";
import { JOB_PURPOSE, RENTAL_PURPOSE } from "./config";

// غياب ترحيل P1 حالة صادقة لا تكسر بقية التطبيق
export function isBalanceMissing(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  return code === "42P01" || code === "42703";
}

export interface BalanceSummary {
  // null قبل تشغيل ترحيل P1، ولا يُعرض صفر وهمي مكانه
  balance: number | null;
  migrationRequired: boolean;
  ledger: Array<{
    id: string;
    kind: string;
    amount: number;
    balanceAfter: number | null;
    paymentId: string | null;
    createdAt: string;
  }>;
  // إنفاق اليوم الحقيقي: دفعات مهام وكراء مكتملة اليوم، لا الشحن
  spendToday: number;
  // خدمات جارية حقيقية: مهام قيد التشغيل وجلسات كراء نشطة
  runningServices: number;
}

// قيد شحن مكتمل في الرصيد مرة واحدة فقط بمفتاح payment_id الفريد في السجل؛
// تكرار نداء الإكمال أو تسوية الدفع الناقص لا يضاعف الرصيد أبدًا
export async function creditTopup(
  db: Pool,
  input: { piUid: string; amount: number; paymentId: string },
): Promise<{ credited: boolean; balance: number }> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const inserted = await client.query<{ id: string }>(
      `insert into balance_ledger (pi_uid, kind, amount, payment_id)
       values ($1, 'topup', $2, $3)
       on conflict (payment_id) do nothing
       returning id`,
      [input.piUid, input.amount, input.paymentId],
    );
    if (inserted.rows.length === 0) {
      const current = await client.query<{ balance: string }>(
        `select balance from prepaid_balances where pi_uid = $1`,
        [input.piUid],
      );
      await client.query("commit");
      return {
        credited: false,
        balance: Number(current.rows[0]?.balance ?? 0),
      };
    }
    const updated = await client.query<{ balance: string }>(
      `insert into prepaid_balances (pi_uid, balance)
       values ($1, $2)
       on conflict (pi_uid) do update
         set balance = prepaid_balances.balance + excluded.balance,
             updated_at = now()
       returning balance`,
      [input.piUid, input.amount],
    );
    const balance = Number(updated.rows[0].balance);
    await client.query(
      `update balance_ledger set balance_after = $2 where id = $1`,
      [inserted.rows[0].id, balance],
    );
    await client.query("commit");
    return { credited: true, balance };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// ملخص الرئيسية الحقيقي للمستخدم المصادق عليه
export async function balanceSummary(
  db: Pool,
  piUid: string,
): Promise<BalanceSummary> {
  const spend = await db.query<{ total: string }>(
    `select coalesce(sum(amount), 0)::text as total from payments_in
     where pi_uid = $1 and status = 'completed'
       and purpose in ($2, $3)
       and completed_at >= date_trunc('day', now())`,
    [piUid, JOB_PURPOSE, RENTAL_PURPOSE],
  );
  const runningJobs = await db.query<{ count: string }>(
    `select count(*)::text as count from jobs
     where requester_uid = $1 and status = 'running'`,
    [piUid],
  );
  let runningRentals = 0;
  try {
    const rentals = await db.query<{ count: string }>(
      `select count(*)::text as count from rental_sessions
       where requester_uid = $1 and status = 'active'`,
      [piUid],
    );
    runningRentals = Number(rentals.rows[0].count);
  } catch (error) {
    // قبل ترحيل المرحلة الثالثة لا جلسات كراء أصلًا
    if (!isBalanceMissing(error)) throw error;
  }
  let serverSpend = 0;
  let runningServers = 0;
  try {
    const debit = await db.query<{ total: string }>(
      `select coalesce(sum(-amount), 0)::text as total from balance_ledger
       where pi_uid = $1 and kind = 'debit'
         and created_at >= date_trunc('day', now())`,
      [piUid],
    );
    serverSpend = Number(debit.rows[0].total);
  } catch (error) {
    if (!isBalanceMissing(error)) throw error;
  }
  try {
    const servers = await db.query<{ count: string }>(
      `select count(*)::text as count from servers
       where owner_pi_uid = $1 and status in ('placing','running')`,
      [piUid],
    );
    runningServers = Number(servers.rows[0].count);
  } catch (error) {
    if (!isBalanceMissing(error)) throw error;
  }
  const base = {
    spendToday: Number(spend.rows[0].total) + serverSpend,
    runningServices:
      Number(runningJobs.rows[0].count) + runningRentals + runningServers,
  };
  try {
    const [balanceRow, ledger] = await Promise.all([
      db.query<{ balance: string }>(
        `select balance from prepaid_balances where pi_uid = $1`,
        [piUid],
      ),
      db.query<{
        id: string;
        kind: string;
        amount: string;
        balance_after: string | null;
        payment_id: string | null;
        created_at: string;
      }>(
        `select id, kind, amount, balance_after, payment_id, created_at
         from balance_ledger where pi_uid = $1
         order by created_at desc limit 20`,
        [piUid],
      ),
    ]);
    return {
      ...base,
      // لا صف رصيد بعد يعني صفرًا حقيقيًا: لم يُشحن شيء
      balance: Number(balanceRow.rows[0]?.balance ?? 0),
      migrationRequired: false,
      ledger: ledger.rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        amount: Number(row.amount),
        balanceAfter:
          row.balance_after === null ? null : Number(row.balance_after),
        paymentId: row.payment_id,
        createdAt: row.created_at,
      })),
    };
  } catch (error) {
    if (!isBalanceMissing(error)) throw error;
    return { ...base, balance: null, migrationRequired: true, ledger: [] };
  }
}
