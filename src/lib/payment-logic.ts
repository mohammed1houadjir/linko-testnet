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

// التحقق الكامل من الدفع مقابل إعدادات المرحلة والمستخدم المتحقق إن توفر
export function verifyPhase1Payment(
  payment: PiPaymentDto,
  expected: { paymentId: string; amount: number; userUid?: string },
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
  if (payment.metadata?.purpose !== PHASE1_PURPOSE) {
    return { ok: false, reason: "purpose_mismatch" };
  }
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    return { ok: false, reason: "payment_cancelled" };
  }
  return { ok: true };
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
