// خدمة مشتركة لمصادقة الطلبات والتحقق من الدفعات وتسجيلها

import type { Pool } from "pg";
import { verifyTopupPayment } from "./balance-logic";
import { getServerConfig, JOB_PURPOSE, PHASE1_PURPOSE, RENTAL_PURPOSE, TOPUP_PURPOSE } from "./config";
import { recordPayment, recordPaymentEvent, upsertUser } from "./db";
import {
  verifyPhase1Payment,
  verifyU2aPayment,
  type PiPaymentDto,
} from "./payment-logic";
import { fetchPiMe, fetchPiPayment, PiApiError } from "./pi-server";
import { parseBearerToken } from "./validation";

export interface AuthenticatedUser {
  uid: string;
  username: string | null;
}

// مصادقة طلب عبر رمز Pi والتحقق منه خادميًا ثم حفظ المستخدم
export async function authenticateRequest(
  request: Request,
  db: Pool,
): Promise<AuthenticatedUser> {
  const token = parseBearerToken(request.headers.get("authorization"));
  if (!token) throw new PiApiError(401, "missing_access_token");
  const me = await fetchPiMe(token);
  const user = { uid: me.uid, username: me.username ?? null };
  await upsertUser(db, user.uid, user.username);
  return user;
}

// جلب دفع والتحقق منه مقابل مبلغ المرحلة وغرضها والمستخدم عند توفره
export async function loadVerifiedPayment(
  paymentId: string,
  userUid?: string,
): Promise<PiPaymentDto> {
  const config = getServerConfig();
  if (!config.piApiKey || config.phase1Amount === null) {
    throw new PiApiError(503, "server_not_configured");
  }
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  const verification = verifyPhase1Payment(payment, {
    paymentId,
    amount: config.phase1Amount,
    userUid,
  });
  if (!verification.ok) {
    // الدفع الملغي حالة مشروعة تُعاد للعميل كما هي دون تنفيذ إضافي
    if (verification.reason === "payment_cancelled") return payment;
    throw new PiApiError(422, verification.reason);
  }
  return payment;
}

// جلب دفع مهمة حوسبة والتحقق منه مقابل سعرها ومعرفها والطالب
export async function loadVerifiedJobPayment(
  paymentId: string,
  expected: { jobId: string; amount: number; userUid: string },
): Promise<PiPaymentDto> {
  const config = getServerConfig();
  if (!config.piApiKey) throw new PiApiError(503, "server_not_configured");
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  const verification = verifyU2aPayment(payment, {
    paymentId,
    amount: expected.amount,
    purpose: JOB_PURPOSE,
    jobId: expected.jobId,
    userUid: expected.userUid,
  });
  if (!verification.ok) {
    if (verification.reason === "payment_cancelled") return payment;
    throw new PiApiError(422, verification.reason);
  }
  return payment;
}

// جلب دفع جلسة كراء والتحقق منه مقابل سعرها ومعرفها والطالب
export async function loadVerifiedRentalPayment(
  paymentId: string,
  expected: { rentalId: string; amount: number; userUid: string },
): Promise<PiPaymentDto> {
  const config = getServerConfig();
  if (!config.piApiKey) throw new PiApiError(503, "server_not_configured");
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  const verification = verifyU2aPayment(payment, {
    paymentId,
    amount: expected.amount,
    purpose: RENTAL_PURPOSE,
    rentalId: expected.rentalId,
    userUid: expected.userUid,
  });
  if (!verification.ok) {
    if (verification.reason === "payment_cancelled") return payment;
    throw new PiApiError(422, verification.reason);
  }
  return payment;
}

// جلب دفع شحن رصيد والتحقق منه مقابل حدود الخادم والمستخدم
export async function loadVerifiedTopupPayment(
  paymentId: string,
  userUid?: string,
): Promise<PiPaymentDto> {
  const config = getServerConfig();
  if (!config.piApiKey) throw new PiApiError(503, "server_not_configured");
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  const verification = verifyTopupPayment(payment, {
    paymentId,
    userUid,
    min: config.topupMin,
    max: config.topupMax,
  });
  if (!verification.ok) {
    if (verification.reason === "payment_cancelled") return payment;
    throw new PiApiError(422, verification.reason);
  }
  return payment;
}

// تحقق من دفع ناقص أيًا كان غرضه: شحن رصيد أو مهمة أو جلسة كراء أو اختبار مرحلة أولى
export async function loadVerifiedAnyPayment(
  db: Pool,
  paymentId: string,
  userUid?: string,
): Promise<{ payment: PiPaymentDto; purpose: string; jobId: string | null; rentalId: string | null }> {
  const config = getServerConfig();
  if (!config.piApiKey) throw new PiApiError(503, "server_not_configured");
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  if (payment.metadata?.purpose === TOPUP_PURPOSE) {
    const verified = await loadVerifiedTopupPayment(paymentId, userUid);
    return { payment: verified, purpose: TOPUP_PURPOSE, jobId: null, rentalId: null };
  }
  if (payment.metadata?.purpose === JOB_PURPOSE) {
    const jobId = payment.metadata?.jobId;
    if (typeof jobId !== "string") throw new PiApiError(422, "job_mismatch");
    const job = await db.query<{ price: string; requester_uid: string }>(
      `select price, requester_uid from jobs where id = $1`,
      [jobId],
    );
    if (job.rows.length === 0) throw new PiApiError(422, "job_not_found");
    const verified = await loadVerifiedJobPayment(paymentId, {
      jobId,
      amount: Number(job.rows[0].price),
      userUid: job.rows[0].requester_uid,
    });
    return { payment: verified, purpose: JOB_PURPOSE, jobId, rentalId: null };
  }
  if (payment.metadata?.purpose === RENTAL_PURPOSE) {
    const rentalId = payment.metadata?.rentalId;
    if (typeof rentalId !== "string") throw new PiApiError(422, "rental_mismatch");
    const rental = await db.query<{ total_price: string; requester_uid: string }>(
      `select total_price, requester_uid from rental_sessions where id = $1`,
      [rentalId],
    );
    if (rental.rows.length === 0) throw new PiApiError(422, "rental_not_found");
    const verified = await loadVerifiedRentalPayment(paymentId, {
      rentalId,
      amount: Number(rental.rows[0].total_price),
      userUid: rental.rows[0].requester_uid,
    });
    return { payment: verified, purpose: RENTAL_PURPOSE, jobId: null, rentalId };
  }
  const verified = await loadVerifiedPayment(paymentId, userUid);
  return { payment: verified, purpose: PHASE1_PURPOSE, jobId: null, rentalId: null };
}

// حفظ الدفع وحدثه في قاعدة البيانات وإرجاع حالته المحلية
export async function persistPayment(
  db: Pool,
  payment: PiPaymentDto,
  eventType: string,
  purpose: string = PHASE1_PURPOSE,
): Promise<string> {
  await upsertUser(db, payment.user_uid, null);
  const status = await recordPayment(db, payment, purpose);
  await recordPaymentEvent(db, payment.identifier, eventType, {
    status,
    txid: payment.transaction?.txid ?? null,
  });
  return status;
}

// تحويل أخطاء Pi إلى رمز حالة مناسب دون تسريب تفاصيل
export function piErrorStatus(error: unknown): number {
  if (error instanceof PiApiError) {
    if (error.status === 401 || error.status === 403) return 401;
    if (error.status === 404) return 404;
    if (error.status === 422 || error.status === 503) return error.status;
    return 502;
  }
  return 500;
}

// رسالة خطأ آمنة للعميل
export function piErrorMessage(error: unknown): string {
  if (error instanceof PiApiError) return error.message;
  return "internal_error";
}
