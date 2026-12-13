// دفع A2U للعمال عبر حزمة Pi الرسمية pi-backend، والبذرة من البيئة فقط

import type { Pool } from "pg";
import { getServerConfig } from "./config";

export type PayoutOutcome =
  | { status: "completed"; amount: number; txid: string }
  | { status: "pending_no_seed"; amount: number }
  | { status: "below_minimum"; amount: number; minimum: number }
  | { status: "failed"; amount: number; error: string };

// قرار الصرف الأوتوماتيكي: يُصرف فقط عند بلوغ الحد الأدنى ووجود بذرة المحفظة
export function shouldAutoPayout(amount: number, minimum: number, hasSeed: boolean): boolean {
  return hasSeed && amount >= minimum && amount > 0;
}

// صرف أوتوماتيكي آمن: لا يرمي أبدًا حتى لا يكسر قبول النتيجة، والحجز يمنع الازدواج
export async function autoPayout(db: Pool, piUid: string): Promise<PayoutOutcome | null> {
  try {
    return await requestPayout(db, piUid);
  } catch {
    return null;
  }
}

// طلب صرف المستحقات المجموعة: بلا بذرة تبقى pending بصدق دون تزييف دفع
export async function requestPayout(
  db: Pool,
  piUid: string,
): Promise<PayoutOutcome> {
  const config = getServerConfig();
  const client = await db.connect();
  let payoutId: string | null = null;
  let amount = 0;
  try {
    await client.query("begin");
    const user = await client.query<{ pending_balance: string }>(
      `select pending_balance from users where pi_uid = $1 for update`,
      [piUid],
    );
    amount = Number(user.rows[0]?.pending_balance ?? 0);
    if (amount < config.payoutMin) {
      await client.query("commit");
      return { status: "below_minimum", amount, minimum: config.payoutMin };
    }
    if (!config.appWalletSeed || !config.piApiKey) {
      await client.query("commit");
      return { status: "pending_no_seed", amount };
    }
    // حجز الرصيد قبل أي نداء خارجي لمنع الصرف المزدوج
    await client.query(
      `update users set pending_balance = 0, updated_at = now() where pi_uid = $1`,
      [piUid],
    );
    const payout = await client.query<{ id: string }>(
      `insert into payouts (pi_uid, amount, status) values ($1, $2, 'processing') returning id`,
      [piUid, amount],
    );
    payoutId = payout.rows[0].id;
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  try {
    // استيراد ديناميكي حتى لا تُحمّل حزمة التوقيع إلا عند الصرف الفعلي
    const PiNetwork = (await import("pi-backend")).default;
    const pi = new PiNetwork(config.piApiKey as string, config.appWalletSeed as string);
    const paymentId = await pi.createPayment({
      amount,
      memo: "linko worker payout",
      metadata: { purpose: "linko_worker_payout", payoutId },
      uid: piUid,
    });
    await db.query(`update payouts set pi_payment_id = $2, updated_at = now() where id = $1`, [
      payoutId,
      paymentId,
    ]);
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);
    await db.query(
      `update payouts set status = 'completed', txid = $2, completed_at = now(), updated_at = now()
       where id = $1`,
      [payoutId, txid],
    );
    return { status: "completed", amount, txid };
  } catch (error) {
    // إعادة الرصيد عند الفشل حتى لا تضيع مستحقات العامل
    const message = error instanceof Error ? error.message.slice(0, 200) : "payout_failed";
    await db.query(
      `update payouts set status = 'failed', error = $2, updated_at = now() where id = $1`,
      [payoutId, message],
    );
    await db.query(
      `update users set pending_balance = pending_balance + $2, updated_at = now() where pi_uid = $1`,
      [piUid, amount],
    );
    return { status: "failed", amount, error: message };
  }
}
