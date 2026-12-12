// اختبارات وحدات منطق المرحلة الأولى مع محاكاة حدود الشبكة فقط

import { describe, expect, it, vi } from "vitest";
import {
  getServerConfig,
  missingRequiredConfig,
  parseBooleanEnv,
  parsePhase1Amount,
  PHASE1_PURPOSE,
} from "@/lib/config";
import {
  amountsEqual,
  derivePaymentStatus,
  verifyPhase1Payment,
  type PiPaymentDto,
} from "@/lib/payment-logic";
import {
  approvePiPayment,
  completePiPayment,
  fetchPiMe,
} from "@/lib/pi-server";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  isValidAccessToken,
  isValidPaymentId,
  isValidTxid,
  parseBearerToken,
} from "@/lib/validation";

// دفع صالح أساسي لتعديله في حالات الرفض
function validPayment(overrides: Partial<PiPaymentDto> = {}): PiPaymentDto {
  return {
    identifier: "payment_123456",
    user_uid: "user-uid-1",
    amount: 0.01,
    memo: "linko phase 1 test payment",
    metadata: { purpose: PHASE1_PURPOSE },
    direction: "user_to_app",
    network: "Pi Testnet",
    status: {
      developer_approved: false,
      transaction_verified: false,
      developer_completed: false,
      cancelled: false,
      user_cancelled: false,
    },
    transaction: null,
    ...overrides,
  };
}

describe("إعدادات المرحلة الأولى", () => {
  it("يقرأ sandbox افتراضيًا true ومبلغًا افتراضيًا صغيرًا", () => {
    const config = getServerConfig({} as NodeJS.ProcessEnv);
    expect(config.sandbox).toBe(true);
    expect(config.phase1Amount).toBe(0.01);
    expect(missingRequiredConfig(config)).toEqual([
      "DATABASE_URL",
      "PI_API_KEY",
    ]);
  });

  it("يرفض المبالغ غير الصالحة أو الزائدة الدقة", () => {
    expect(parsePhase1Amount("0")).toBeNull();
    expect(parsePhase1Amount("-1")).toBeNull();
    expect(parsePhase1Amount("101")).toBeNull();
    expect(parsePhase1Amount("0.00000001")).toBeNull();
    expect(parsePhase1Amount("0.25")).toBe(0.25);
  });

  it("يحلل القيم المنطقية بأمان", () => {
    expect(parseBooleanEnv("false", true)).toBe(false);
    expect(parseBooleanEnv("true", false)).toBe(true);
    expect(parseBooleanEnv("غير معروف", true)).toBe(true);
  });
});

describe("التحقق من المدخلات", () => {
  it("يقبل المعرفات الصحيحة ويرفض المشوهة", () => {
    expect(isValidPaymentId("payment_123456")).toBe(true);
    expect(isValidPaymentId("../etc")).toBe(false);
    expect(isValidTxid("a".repeat(64))).toBe(true);
    expect(isValidTxid("ليس-معاملة")).toBe(false);
    expect(isValidAccessToken("token-value-123")).toBe(true);
    expect(isValidAccessToken("token with spaces")).toBe(false);
  });

  it("يستخرج Bearer فقط بالصيغة الصحيحة", () => {
    expect(parseBearerToken("Bearer token-value-123")).toBe("token-value-123");
    expect(parseBearerToken("token-value-123")).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
  });
});

describe("التحقق من دفع Pi", () => {
  const expected = {
    paymentId: "payment_123456",
    amount: 0.01,
    userUid: "user-uid-1",
  };

  it("يقبل الدفع المطابق للمبلغ والغرض والمستخدم والاتجاه", () => {
    expect(verifyPhase1Payment(validPayment(), expected)).toEqual({ ok: true });
  });

  it("يرفض اختلاف المبلغ أو المستخدم أو الغرض أو الاتجاه", () => {
    expect(verifyPhase1Payment(validPayment({ amount: 1 }), expected).ok).toBe(false);
    expect(
      verifyPhase1Payment(validPayment({ user_uid: "other" }), expected).ok,
    ).toBe(false);
    expect(
      verifyPhase1Payment(validPayment({ metadata: { purpose: "x" } }), expected)
        .ok,
    ).toBe(false);
    expect(
      verifyPhase1Payment(validPayment({ direction: "app_to_user" }), expected)
        .ok,
    ).toBe(false);
  });

  it("يقارن المبالغ بدقة سبع خانات ويشتق الحالة", () => {
    expect(amountsEqual(0.01, 0.0100000)).toBe(true);
    expect(amountsEqual(0.01, 0.0100001)).toBe(false);
    expect(
      derivePaymentStatus(
        validPayment({
          status: { developer_approved: true, developer_completed: true },
        }),
      ),
    ).toBe("completed");
    expect(
      derivePaymentStatus(validPayment({ status: { cancelled: true } })),
    ).toBe("cancelled");
  });
});

describe("عميل Pi الخادمي", () => {
  it("يتحقق من المستخدم عبر /me برمز Bearer", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ uid: "user-uid-1", username: "mohammed" }),
    ) as unknown as typeof fetch;
    await expect(fetchPiMe("token-value-123", fetchFn)).resolves.toEqual({
      uid: "user-uid-1",
      username: "mohammed",
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "https://api.minepi.com/v2/me",
      expect.objectContaining({
        headers: { Authorization: "Bearer token-value-123" },
      }),
    );
  });

  it("يوافق ويكمل بمفتاح الخادم وجسم txid الصحيح", async () => {
    const fetchFn = vi.fn(async () => Response.json(validPayment())) as unknown as typeof fetch;
    await approvePiPayment("server-key", "payment_123456", fetchFn);
    await completePiPayment(
      "server-key",
      "payment_123456",
      "a".repeat(64),
      fetchFn,
    );
    const calls = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toContain("/payments/payment_123456/approve");
    expect(calls[0][1].headers.Authorization).toBe("Key server-key");
    expect(calls[1][0]).toContain("/payments/payment_123456/complete");
    expect(JSON.parse(calls[1][1].body)).toEqual({ txid: "a".repeat(64) });
  });
});

describe("تحديد المعدل", () => {
  it("يسمح حتى الحد ثم يرفض داخل النافذة نفسها", () => {
    const key = `test-${Date.now()}`;
    expect(checkRateLimit(key, 2, 60_000, 1000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 60_000, 2000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 60_000, 3000).allowed).toBe(false);
    expect(checkRateLimit(key, 2, 60_000, 70_000).allowed).toBe(true);
  });
});
