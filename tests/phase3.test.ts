// اختبارات وحدة لمنطق كراء السيرفرات: قدرات حقيقية وتسعير شبكة وتسوية محجوز

import { describe, expect, it } from "vitest";
import {
  isValidRentalDuration,
  nodeScore,
  rentalSettlement,
  sanitizeCapabilities,
  suggestedPricePerMinute,
} from "../src/lib/rental-logic";
import { verifyU2aPayment } from "../src/lib/payment-logic";
import { RENTAL_PURPOSE } from "../src/lib/config";

const caps = {
  cpuCores: 8,
  deviceMemoryGb: 8,
  connectionType: "4g",
  downlinkMbps: 20,
  rttMs: 80,
  platform: "Android",
  sessionUptimeSeconds: 120,
};
const perf = {
  reputation: 101,
  tasksDone: 10,
  tasksFailed: 1,
  avgExecMs: 5_000,
  disconnects: 0,
};

describe("قدرات العقد الحقيقية", () => {
  it("يقبل قيمًا حقيقية ضمن الحدود", () => {
    expect(sanitizeCapabilities(caps).cpuCores).toBe(8);
  });
  it("غياب القدرة يبقى غير متاح بصدق لا رقمًا وهميًا", () => {
    const clean = sanitizeCapabilities({});
    expect(clean.cpuCores).toBeNull();
    expect(clean.deviceMemoryGb).toBeNull();
    expect(clean.platform).toBeNull();
  });
  it("يرفض قيمًا مستحيلة أو محقونة", () => {
    const clean = sanitizeCapabilities({
      cpuCores: 99999,
      deviceMemoryGb: -1,
      platform: "x".repeat(500),
    });
    expect(clean.cpuCores).toBeNull();
    expect(clean.deviceMemoryGb).toBeNull();
    expect(clean.platform).toHaveLength(80);
  });
});

describe("تسعير الشبكة واختيار العقدة", () => {
  it("عقدة أقوى وأوثق أغلى من عقدة ضعيفة", () => {
    const strong = suggestedPricePerMinute(caps, perf);
    const weak = suggestedPricePerMinute(
      { ...caps, cpuCores: 1, deviceMemoryGb: null, downlinkMbps: null },
      { ...perf, reputation: 60, tasksDone: 0, tasksFailed: 5, disconnects: 5 },
    );
    expect(strong).toBeGreaterThan(weak);
    expect(weak).toBeGreaterThanOrEqual(0.001);
  });
  it("درجة الاختيار التلقائي تفضل القدرة والموثوقية مقابل السعر", () => {
    const a = nodeScore(caps, perf, 0.01);
    const b = nodeScore({ ...caps, cpuCores: 1 }, perf, 0.01);
    expect(a).toBeGreaterThan(b);
  });
  it("مدة الكراء محدودة", () => {
    expect(isValidRentalDuration(15)).toBe(true);
    expect(isValidRentalDuration(0)).toBe(false);
    expect(isValidRentalDuration(100_000)).toBe(false);
  });
});

describe("تسوية جلسة الكراء المحجوزة", () => {
  const started = new Date("2026-12-13T12:00:00Z");
  const ends = new Date("2026-12-13T12:15:00Z");
  it("ينتظر أثناء الجلسة الحية", () => {
    expect(
      rentalSettlement({
        totalPrice: 0.15,
        durationMinutes: 15,
        heartbeats: 30,
        startedAt: started,
        endsAt: ends,
        lastHeartbeatAt: new Date("2026-12-13T12:05:00Z"),
        now: new Date("2026-12-13T12:05:10Z"),
      }).action,
    ).toBe("wait");
  });
  it("يحرر حصة العامل عند إثبات النبض الكافي", () => {
    const decision = rentalSettlement({
      totalPrice: 0.15,
      durationMinutes: 15,
      heartbeats: 90,
      startedAt: started,
      endsAt: ends,
      lastHeartbeatAt: ends,
      now: new Date("2026-12-13T12:16:00Z"),
    });
    expect(decision.action).toBe("release");
    if (decision.action === "release") expect(decision.workerAmount).toBe(0.12);
  });
  it("يسترد كاملًا عند موت العقدة مبكرًا دون إثبات كافٍ", () => {
    const decision = rentalSettlement({
      totalPrice: 0.15,
      durationMinutes: 15,
      heartbeats: 3,
      startedAt: started,
      endsAt: ends,
      lastHeartbeatAt: new Date("2026-12-13T12:00:30Z"),
      now: new Date("2026-12-13T12:02:00Z"),
    });
    expect(decision.action).toBe("refund");
    if (decision.action === "refund") expect(decision.refundAmount).toBe(0.15);
  });
  it("تسوية جزئية عند موت متأخر بعد إثبات أغلب الجلسة", () => {
    const decision = rentalSettlement({
      totalPrice: 0.15,
      durationMinutes: 15,
      heartbeats: 72,
      startedAt: started,
      endsAt: ends,
      lastHeartbeatAt: new Date("2026-12-13T12:12:00Z"),
      now: new Date("2026-12-13T12:13:00Z"),
    });
    expect(decision.action).toBe("partial");
    if (decision.action === "partial") {
      expect(decision.workerAmount + decision.refundAmount).toBeLessThanOrEqual(0.15);
    }
  });
});

describe("تحقق دفع الكراء المحجوز", () => {
  it("يرفض دفعًا بمعرف جلسة مختلف", () => {
    const result = verifyU2aPayment(
      {
        identifier: "pay1",
        user_uid: "u1",
        amount: 0.15,
        direction: "user_to_app",
        metadata: { purpose: RENTAL_PURPOSE, rentalId: "other" },
      },
      {
        paymentId: "pay1",
        amount: 0.15,
        purpose: RENTAL_PURPOSE,
        rentalId: "rental1",
        userUid: "u1",
      },
    );
    expect(result.ok).toBe(false);
  });
});
