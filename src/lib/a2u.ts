// دفع A2U عبر حزمة Pi الرسمية، مع تسوية غير المكتمل ومنع الدفع المزدوج
// القاعدة: يُحفظ payment id قبل الإرسال، ولا يُعاد الرصيد عند غموض ما بعد الإرسال

import type { Pool } from "pg";
import { getServerConfig } from "./config";
import { incompleteA2uAction } from "./p7-logic";
import {
  cancelPiPayment,
  completePiPayment,
  fetchIncompleteServerPayments,
} from "./pi-server";

export type PayoutOutcome =
  | { status: "completed"; amount: number; txid: string }
  | { status: "pending_no_seed"; amount: number }
  | { status: "below_minimum"; amount: number; minimum: number }
  | { status: "needs_reconcile"; amount: number; paymentId: string }
  | { status: "failed"; amount: number; error: string };

export function shouldAutoPayout(amount: number, minimum: number, hasSeed: boolean): boolean {
  return hasSeed && amount >= minimum && amount > 0;
}

export async function autoPayout(db: Pool, piUid: string): Promise<PayoutOutcome | null> {
  try {
    return await requestPayout(db, piUid);
  } catch {
    return null;
  }
}

// إنشاء عميل pi-backend الرسمي من أسرار البيئة فقط
async function piClient() {
  const config = getServerConfig();
  if (!config.piApiKey || !config.appWalletSeed) return null;
  const PiNetwork = (await import("pi-backend")).default;
  return new PiNetwork(config.piApiKey, config.appWalletSeed);
}

// تحديث صف صرف مع تدهور صادق قبل ترحيل P7 لأعمدة المحاولات
async function markPayout(
  db: Pool,
  payoutId: string,
  status: string,
  fields: { paymentId?: string; txid?: string; error?: string } = {},
): Promise<void> {
  try {
    await db.query(
      `update payouts set status = $2,
         pi_payment_id = coalesce($3, pi_payment_id),
         txid = coalesce($4, txid),
         error = $5,
         attempts = attempts + 1,
         last_attempt_at = now(),
         completed_at = case when $2 = 'completed' then now() else completed_at end,
         updated_at = now()
       where id = $1`,
      [payoutId, status, fields.paymentId ?? null, fields.txid ?? null, fields.error ?? null],
    );
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code !== "42703" && code !== "23514") throw error;
    await db.query(
      `update payouts set status = $2,
         pi_payment_id = coalesce($3, pi_payment_id),
         txid = coalesce($4, txid),
         error = $5,
         completed_at = case when $2 = 'completed' then now() else completed_at end,
         updated_at = now()
       where id = $1`,
      [payoutId, status === "needs_reconcile" ? "processing" : status,
        fields.paymentId ?? null, fields.txid ?? null, fields.error ?? null],
    );
  }
}

// تسوية كل دفع A2U غير مكتمل: إكمال ذي معاملة، إرسال وإكمال المعروف، إلغاء المجهول بلا معاملة
export async function settleIncompleteA2u(db: Pool): Promise<{
  found: number; completed: number; submitted: number; cancelled: number; failed: number;
}> {
  const result = { found: 0, completed: 0, submitted: 0, cancelled: 0, failed: 0 };
  const config = getServerConfig();
  if (!config.piApiKey) return result;
  const payments = await fetchIncompleteServerPayments(config.piApiKey);
  result.found = payments.length;
  for (const payment of payments) {
    try {
      const action = incompleteA2uAction(payment);
      const payoutId = typeof payment.metadata?.payoutId === "string"
        ? payment.metadata.payoutId : null;
      if (action === "already_done") continue;
      if (action === "complete" && payment.transaction?.txid) {
        await completePiPayment(config.piApiKey, payment.identifier, payment.transaction.txid);
        if (payoutId) {
          await markPayout(db, payoutId, "completed", {
            paymentId: payment.identifier, txid: payment.transaction.txid,
          }).catch(() => undefined);
        } else {
          await db.query(
            `update payouts set status = 'completed', txid = $2, completed_at = now(), updated_at = now()
             where pi_payment_id = $1`,
            [payment.identifier, payment.transaction.txid],
          ).catch(() => undefined);
        }
        result.completed += 1;
      } else if (action === "submit_and_complete") {
        const pi = await piClient();
        if (!pi) { result.failed += 1; continue; }
        // حفظ معرف الدفع محليًا قبل أي إرسال للبلوكتشين
        if (payoutId) {
          await markPayout(db, payoutId, "processing", { paymentId: payment.identifier })
            .catch(() => undefined);
        }
        const txid = await pi.submitPayment(payment.identifier);
        await pi.completePayment(payment.identifier, txid);
        if (payoutId) {
          await markPayout(db, payoutId, "completed", { paymentId: payment.identifier, txid })
            .catch(() => undefined);
        }
        result.submitted += 1;
        result.completed += 1;
      } else {
        await cancelPiPayment(config.piApiKey, payment.identifier);
        if (payoutId) {
          // إلغاء بلا معاملة يعيد المستحقات مرة واحدة فقط لصف لم يُسترد
          const row = await db.query<{ pi_uid: string; amount: string; status: string }>(
            "select pi_uid, amount, status from payouts where id = $1", [payoutId],
          ).catch(() => ({ rows: [] as Array<{ pi_uid: string; amount: string; status: string }> }));
          if (row.rows[0] && row.rows[0].status !== "cancelled" && row.rows[0].status !== "completed") {
            await markPayout(db, payoutId, "cancelled", { paymentId: payment.identifier })
              .catch(() => undefined);
            await db.query(
              "update users set pending_balance = pending_balance + $2, updated_at = now() where pi_uid = $1",
              [row.rows[0].pi_uid, Number(row.rows[0].amount)],
            ).catch(() => undefined);
          }
        }
        result.cancelled += 1;
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

// صرف المستحقات المجموعة؛ قبل إنشاء دفع جديد تُسوّى غير المكتملة أولًا
export async function requestPayout(db: Pool, piUid: string): Promise<PayoutOutcome> {
  const config = getServerConfig();
  await settleIncompleteA2u(db).catch(() => undefined);
  const client = await db.connect();
  let payoutId: string | null = null;
  let amount = 0;
  try {
    await client.query("begin");
    const user = await client.query<{ pending_balance: string }>(
      "select pending_balance from users where pi_uid = $1 for update", [piUid],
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
    await client.query(
      "update users set pending_balance = 0, updated_at = now() where pi_uid = $1", [piUid],
    );
    try {
      const payout = await client.query<{ id: string }>(
        `insert into payouts (pi_uid, amount, status, kind, reference)
         values ($1, $2, 'processing', 'worker_payout', 'payout:' || gen_random_uuid()::text)
         returning id`,
        [piUid, amount],
      );
      payoutId = payout.rows[0].id;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code) : "";
      if (code !== "42703") throw error;
      const payout = await client.query<{ id: string }>(
        "insert into payouts (pi_uid, amount, status) values ($1, $2, 'processing') returning id",
        [piUid, amount],
      );
      payoutId = payout.rows[0].id;
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  let paymentId: string | null = null;
  try {
    const pi = await piClient();
    if (!pi) throw new Error("payout_not_configured");
    paymentId = await pi.createPayment({
      amount,
      memo: "linko worker payout",
      metadata: { purpose: "linko_worker_payout", payoutId },
      uid: piUid,
    });
    // حفظ payment id قبل الإرسال: أي انقطاع بعده قابل للمصالحة لا لإعادة الدفع
    await markPayout(db, payoutId as string, "processing", { paymentId });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);
    await markPayout(db, payoutId as string, "completed", { paymentId, txid });
    return { status: "completed", amount, txid };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "payout_failed";
    if (paymentId) {
      // قد تكون المعاملة أُرسلت؛ لا إعادة رصيد ولا دفع جديد حتى المصالحة
      await markPayout(db, payoutId as string, "needs_reconcile", { paymentId, error: message })
        .catch(() => undefined);
      return { status: "needs_reconcile", amount, paymentId };
    }
    await markPayout(db, payoutId as string, "failed", { error: message }).catch(() => undefined);
    await db.query(
      "update users set pending_balance = pending_balance + $2, updated_at = now() where pi_uid = $1",
      [piUid, amount],
    );
    return { status: "failed", amount, error: message };
  }
}

// مسح أوتوماتيكي لكل مستحق بلغ الحد، بعد تسوية غير المكتملة
export async function settleAutoPayouts(db: Pool, limit = 50): Promise<number> {
  const config = getServerConfig();
  await settleIncompleteA2u(db).catch(() => undefined);
  if (!config.appWalletSeed || !config.piApiKey) return 0;
  const rows = await db.query<{ pi_uid: string }>(
    `select pi_uid from users where pending_balance >= $1
     order by pending_balance desc limit $2`,
    [config.payoutMin, Math.max(1, Math.min(200, limit))],
  );
  let completed = 0;
  for (const row of rows.rows) {
    const outcome = await autoPayout(db, row.pi_uid);
    if (outcome?.status === "completed") completed += 1;
  }
  return completed;
}
