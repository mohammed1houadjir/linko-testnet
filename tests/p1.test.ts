// اختبارات المرحلة P1: حدود شحن الرصيد والتحقق من دفعته وقيدها مرة واحدة

import { describe, expect, it, vi } from "vitest";
import {
  parseTopupAmount,
  verifyTopupPayment,
} from "@/lib/balance-logic";
import { creditTopup } from "@/lib/balance-service";
import { getServerConfig, TOPUP_PURPOSE } from "@/lib/config";
import type { PiPaymentDto } from "@/lib/payment-logic";

// دفع شحن صالح أساسي لتعديله في حالات الرفض
function topupPayment(overrides: Partial<PiPaymentDto> = {}): PiPaymentDto {
  return {
    identifier: "topup_123456",
    user_uid: "user-uid-1",
    amount: 0.5,
    memo: "linko unified balance top-up",
    metadata: { purpose: TOPUP_PURPOSE },
    direction: "user_to_app",
    network: "Pi Testnet",
    status: { developer_approved: true, developer_completed: true },
    transaction: { txid: "a".repeat(64), verified: true },
    ...overrides,
  };
}

describe("حدود شحن الرصيد الموحد", () => {
  it("يقبل مبلغًا ضمن حدود الخادم ويرفض خارجها أو الزائد الدقة", () => {
    const limits = { min: 0.01, max: 100 };
    expect(parseTopupAmount(0.5, limits)).toBe(0.5);
    expect(parseTopupAmount(0.001, limits)).toBeNull();
    expect(parseTopupAmount(101, limits)).toBeNull();
    expect(parseTopupAmount(0.00000001, limits)).toBeNull();
    expect(parseTopupAmount("0.5", limits)).toBeNull();
    expect(parseTopupAmount(-1, limits)).toBeNull();
  });

  it("يقرأ حدود الشحن من البيئة مع افتراضي آمن", () => {
    const config = getServerConfig({} as NodeJS.ProcessEnv);
    expect(config.topupMin).toBe(0.01);
    expect(config.topupMax).toBe(100);
    const custom = getServerConfig({
      PI_TOPUP_MIN: "0.1",
      PI_TOPUP_MAX: "10",
    } as unknown as NodeJS.ProcessEnv);
    expect(custom.topupMin).toBe(0.1);
    expect(custom.topupMax).toBe(10);
  });
});

describe("التحقق من دفع الشحن", () => {
  const expected = {
    paymentId: "topup_123456",
    userUid: "user-uid-1",
    min: 0.01,
    max: 100,
  };

  it("يقبل الشحن المطابق للغرض والمستخدم والحدود", () => {
    expect(verifyTopupPayment(topupPayment(), expected)).toEqual({ ok: true });
  });

  it("يرفض اختلاف الغرض أو المستخدم أو الاتجاه أو تجاوز الحد", () => {
    expect(
      verifyTopupPayment(topupPayment({ metadata: { purpose: "x" } }), expected)
        .ok,
    ).toBe(false);
    expect(
      verifyTopupPayment(topupPayment({ user_uid: "other" }), expected).ok,
    ).toBe(false);
    expect(
      verifyTopupPayment(topupPayment({ direction: "app_to_user" }), expected)
        .ok,
    ).toBe(false);
    expect(
      verifyTopupPayment(topupPayment({ amount: 1000 }), expected).ok,
    ).toBe(false);
    expect(
      verifyTopupPayment(
        topupPayment({ status: { cancelled: true } }),
        expected,
      ),
    ).toEqual({ ok: false, reason: "payment_cancelled" });
  });
});

describe("قيد الشحن مرة واحدة", () => {
  // قاعدة وهمية في الاختبار فقط تحاكي تعارض مفتاح الدفعة الفريد
  function fakeDb(alreadyCredited: boolean) {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("insert into balance_ledger")) {
        return { rows: alreadyCredited ? [] : [{ id: "ledger-1" }] };
      }
      if (sql.includes("insert into prepaid_balances")) {
        return { rows: [{ balance: "0.5" }] };
      }
      if (sql.includes("select balance from prepaid_balances")) {
        return { rows: [{ balance: "0.5" }] };
      }
      return { rows: [] };
    });
    return {
      connect: async () => ({ query, release: () => undefined }),
      query,
    };
  }

  it("يقيد الشحن الجديد ويعيد الرصيد بعد القيد", async () => {
    const db = fakeDb(false);
    await expect(
      creditTopup(db as never, {
        piUid: "user-uid-1",
        amount: 0.5,
        paymentId: "topup_123456",
      }),
    ).resolves.toEqual({ credited: true, balance: 0.5 });
  });

  it("تكرار القيد للدفعة نفسها لا يضاعف الرصيد", async () => {
    const db = fakeDb(true);
    await expect(
      creditTopup(db as never, {
        piUid: "user-uid-1",
        amount: 0.5,
        paymentId: "topup_123456",
      }),
    ).resolves.toEqual({ credited: false, balance: 0.5 });
    const sqlCalls = db.query.mock.calls.map((call) => String(call[0]));
    expect(
      sqlCalls.some((sql) => sql.includes("insert into prepaid_balances")),
    ).toBe(false);
  });
});
