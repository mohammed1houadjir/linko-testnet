// إكمال دفع U2A بعد تحقق الخادم من الدفع والمعاملة

import { NextResponse } from "next/server";
import { creditTopup, isBalanceMissing } from "@/lib/balance-service";
import { getServerConfig, TOPUP_PURPOSE } from "@/lib/config";
import { getPool } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import {
  authenticateRequest,
  loadVerifiedAnyPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { completePiPayment } from "@/lib/pi-server";
import { isValidPaymentId, isValidTxid } from "@/lib/validation";

export const dynamic = "force-dynamic";

// الإكمال بشكل آمن عند التكرار مع مطابقة معرف المعاملة
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "payment-complete", 20);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request);
  if (!body || !isValidPaymentId(body.paymentId) || !isValidTxid(body.txid)) {
    return errorResponse(400, "invalid_payment_completion");
  }
  const db = getPool();
  const apiKey = getServerConfig().piApiKey;
  if (!db || !apiKey) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    let { payment, purpose } = await loadVerifiedAnyPayment(db, body.paymentId, user.uid);
    const platformTxid = payment.transaction?.txid;
    if (platformTxid && platformTxid !== body.txid) {
      return errorResponse(422, "txid_mismatch");
    }
    if (!payment.status?.developer_completed) {
      await completePiPayment(apiKey, body.paymentId, body.txid);
      ({ payment, purpose } = await loadVerifiedAnyPayment(db, body.paymentId, user.uid));
    }
    const status = await persistPayment(db, payment, "completed", purpose);
    let balance: number | null = null;
    if (purpose === TOPUP_PURPOSE) {
      // قيد الشحن مرة واحدة فقط مهما تكرر نداء الإكمال
      try {
        const credited = await creditTopup(db, {
          piUid: payment.user_uid,
          amount: payment.amount,
          paymentId: payment.identifier,
        });
        balance = credited.balance;
      } catch (error) {
        if (isBalanceMissing(error)) {
          return errorResponse(503, "balance_migration_required");
        }
        throw error;
      }
    }
    return NextResponse.json({
      ok: true,
      paymentId: payment.identifier,
      status,
      txid: payment.transaction?.txid ?? body.txid,
      balance,
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
