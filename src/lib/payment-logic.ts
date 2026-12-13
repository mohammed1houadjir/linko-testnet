// منطق نقي للتحقق من دفع Pi القادم من Platform API قبل قبوله

import { PHASE1_PURPOSE } from "./config";

export interface PiPaymentDto {
  identifier: string;
  user_uid: string;
  amount: number;
  memo?: string;
  metadata?: Record<string, unknown> | null;
  direction?: string;
  network?: string;
  status?: {
    developer_approved?: boolean;
    transaction_verified?: boolean;
    developer_completed?: boolean;
    cancelled?: boolean;
    user_cancelled?: boolean;
  };
  transaction?: {
    txid?: string;
    verified?: boolean;
  } | null;
}

export type PaymentVerification =
  | { ok: true }
  | { ok: false; reason: string };

// مقارنة مبالغ Pi بدقة سبع خانات عشرية
export function amountsEqual(a: number, b: number): boolean {
  return Math.round(a * 10_000_000) === Math.round(b * 10_000_000);
}

// التحقق الكامل من دفع U2A مقابل المبلغ والغرض والمستخدم المتوقعين
export function verifyU2aPayment(
  payment: PiPaymentDto,
  expected: {
    paymentId: string;
    amount: number;
    purpose: string;
    userUid?: string;
    jobId?: string;
    rentalId?: string;
  },
): PaymentVerification {
  if (payment.identifier !== expected.paymentId) {
    return { ok: false, reason: "payment_id_mismatch" };
  }
  if (typeof payment.amount !== "number" || !amountsEqual(payment.amount, expected.amount)) {
    return { ok: false, reason: "amount_mismatch" };
  }
  if (expected.userUid && payment.user_uid !== expected.userUid) {
    return { ok: false, reason: "user_mismatch" };
  }
  if (payment.direction && payment.direction !== "user_to_app") {
    return { ok: false, reason: "direction_mismatch" };
  }
  if (payment.metadata?.purpose !== expected.purpose) {
    return { ok: false, reason: "purpose_mismatch" };
  }
  if (expected.jobId && payment.metadata?.jobId !== expected.jobId) {
    return { ok: false, reason: "job_mismatch" };
  }
  if (expected.rentalId && payment.metadata?.rentalId !== expected.rentalId) {
    return { ok: false, reason: "rental_mismatch" };
  }
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    return { ok: false, reason: "payment_cancelled" };
  }
  return { ok: true };
}

// غلاف توافق لدفع اختبار المرحلة الأولى
export function verifyPhase1Payment(
  payment: PiPaymentDto,
  expected: { paymentId: string; amount: number; userUid?: string },
): PaymentVerification {
  return verifyU2aPayment(payment, { ...expected, purpose: PHASE1_PURPOSE });
}

// اشتقاق حالة الدفع المحلية من حالة Platform API
export function derivePaymentStatus(
  payment: PiPaymentDto,
): "created" | "approved" | "completed" | "cancelled" {
  if (payment.status?.developer_completed) return "completed";
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    return "cancelled";
  }
  if (payment.status?.developer_approved) return "approved";
  return "created";
}
