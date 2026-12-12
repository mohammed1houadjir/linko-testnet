// موافقة وإكمال دفع U2A لمهمة حوسبة وربطه بها ثم تشغيلها

import { NextResponse } from "next/server";
import { getServerConfig, JOB_PURPOSE } from "@/lib/config";
import { getPool } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import {
  authenticateRequest,
  loadVerifiedJobPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { approvePiPayment, completePiPayment } from "@/lib/pi-server";
import { isValidPaymentId, isValidTxid } from "@/lib/validation";

export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// إجراء approve أو complete لدفع المهمة بعد تحقق كامل
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const limited = enforceRateLimit(request, "job-pay", 30);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const { id: jobId } = await context.params;
  if (!UUID_PATTERN.test(jobId)) return errorResponse(400, "invalid_job_id");
  const body = await readJsonBody(request);
  if (
    !body ||
    !isValidPaymentId(body.paymentId) ||
    (body.action !== "approve" && body.action !== "complete") ||
    (body.action === "complete" && !isValidTxid(body.txid))
  ) {
    return errorResponse(400, "invalid_job_payment");
  }
  const db = getPool();
  const apiKey = getServerConfig().piApiKey;
  if (!db || !apiKey) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const jobRow = await db.query<{ price: string; status: string }>(
      `select price, status from jobs where id = $1 and requester_uid = $2`,
      [jobId, user.uid],
    );
    if (jobRow.rows.length === 0) return errorResponse(404, "job_not_found");
    const expected = {
      jobId,
      amount: Number(jobRow.rows[0].price),
      userUid: user.uid,
    };
    let payment = await loadVerifiedJobPayment(body.paymentId, expected);
    if (payment.status?.cancelled || payment.status?.user_cancelled) {
      const status = await persistPayment(db, payment, "job_cancelled", JOB_PURPOSE);
      await db.query(
        `update jobs set status = 'cancelled', updated_at = now()
         where id = $1 and status = 'pending_payment'`,
        [jobId],
      );
      return NextResponse.json({ ok: true, status, jobStatus: "cancelled" });
    }
    if (body.action === "approve") {
      if (!payment.status?.developer_approved && !payment.status?.developer_completed) {
        await approvePiPayment(apiKey, body.paymentId);
        payment = await loadVerifiedJobPayment(body.paymentId, expected);
      }
      const status = await persistPayment(db, payment, "job_approved", JOB_PURPOSE);
      return NextResponse.json({ ok: true, status });
    }
    const txid = body.txid as string;
    if (payment.transaction?.txid && payment.transaction.txid !== txid) {
      return errorResponse(422, "txid_mismatch");
    }
    if (!payment.status?.developer_completed) {
      await completePiPayment(apiKey, body.paymentId, txid);
      payment = await loadVerifiedJobPayment(body.paymentId, expected);
    }
    const status = await persistPayment(db, payment, "job_completed", JOB_PURPOSE);
    // تشغيل المهمة مرة واحدة فقط بعد اكتمال الدفع فعليًا
    await db.query(
      `update jobs set status = 'running', payment_id = $2, updated_at = now()
       where id = $1 and status = 'pending_payment'`,
      [jobId, body.paymentId],
    );
    const current = await db.query<{ status: string }>(
      `select status from jobs where id = $1`,
      [jobId],
    );
    return NextResponse.json({
      ok: true,
      status,
      jobStatus: current.rows[0]?.status ?? "running",
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
