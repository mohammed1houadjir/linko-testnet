// اختبارات وحدة لمنطق الحوسبة الحتمي والتوافق والمكافآت

import { describe, expect, it } from "vitest";
import {
  consensusDecision,
  countWords,
  isNodeAvailable,
  isValidResultHash,
  NODE_TTL_SECONDS,
  splitText,
  validateAndChunkJob,
  workerReward,
} from "../src/lib/compute-logic";
import { verifyU2aPayment } from "../src/lib/payment-logic";

describe("تقسيم النص وعد الكلمات", () => {
  it("يقسم على حدود الأسطر دون تجاوز الحد", () => {
    const chunks = splitText("aaa\nbbb\nccc", 7);
    expect(chunks.every((c) => c.length <= 7)).toBe(true);
    expect(chunks.join("\n")).toBe("aaa\nbbb\nccc");
  });
  it("يعد الكلمات حتميًا بالعربية والإنجليزية", () => {
    expect(countWords("  مرحبا   بالعالم hello ")).toBe(3);
    expect(countWords("   ")).toBe(0);
  });
});

describe("التحقق من المهام المسموحة فقط", () => {
  it("يرفض نوع مهمة غير مسموح", () => {
    expect(validateAndChunkJob("run_code", { text: "x" }).ok).toBe(false);
  });
  it("يرفض نصًا فارغًا أو ضخمًا", () => {
    expect(validateAndChunkJob("word_count", { text: " " }).ok).toBe(false);
    expect(
      validateAndChunkJob("word_count", { text: "a".repeat(100_001) }).ok,
    ).toBe(false);
  });
  it("يقبل مهمة نص ويقسمها", () => {
    const result = validateAndChunkJob("sha256_lines", { text: "a\nb" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.micros).toHaveLength(1);
  });
  it("يرفض صورة غير آمنة أو عرضًا خارج الحدود", () => {
    expect(
      validateAndChunkJob("image_resize", {
        imageDataUrl: "data:text/html;base64,PHNjcmlwdD4=",
        targetWidth: 256,
      }).ok,
    ).toBe(false);
    expect(
      validateAndChunkJob("image_resize", {
        imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
        targetWidth: 8,
      }).ok,
    ).toBe(false);
  });
});

describe("توافق العاملين والعامل الثالث", () => {
  const h1 = "a".repeat(64);
  const h2 = "b".repeat(64);
  it("ينتظر عاملًا ثانيًا", () => {
    expect(consensusDecision([{ workerUid: "u1", hash: h1 }]).state).toBe("waiting");
  });
  it("يقبل بتطابق بصمتين", () => {
    const decision = consensusDecision([
      { workerUid: "u1", hash: h1 },
      { workerUid: "u2", hash: h1 },
    ]);
    expect(decision.state).toBe("accepted");
  });
  it("يطلب ثالثًا عند الاختلاف ثم يحسم لصالح المتطابقين", () => {
    expect(
      consensusDecision([
        { workerUid: "u1", hash: h1 },
        { workerUid: "u2", hash: h2 },
      ]).state,
    ).toBe("tiebreak");
    const decision = consensusDecision([
      { workerUid: "u1", hash: h1 },
      { workerUid: "u2", hash: h2 },
      { workerUid: "u3", hash: h2 },
    ]);
    expect(decision.state).toBe("accepted");
    if (decision.state === "accepted") {
      expect(decision.winners).toEqual(["u2", "u3"]);
      expect(decision.losers).toEqual(["u1"]);
    }
  });
  it("يفشل عند اختلاف الثلاثة", () => {
    expect(
      consensusDecision([
        { workerUid: "u1", hash: h1 },
        { workerUid: "u2", hash: h2 },
        { workerUid: "u3", hash: "c".repeat(64) },
      ]).state,
    ).toBe("failed");
  });
});

describe("المكافآت والبصمات ودفع المهمة", () => {
  it("لا تتجاوز مكافآت العمال حصتهم من السعر", () => {
    const reward = workerReward(0.1, 1, 2);
    expect(reward * 2).toBeLessThanOrEqual(0.08);
    expect(reward).toBeGreaterThan(0);
  });
  it("يتحقق من شكل البصمة", () => {
    expect(isValidResultHash("a".repeat(64))).toBe(true);
    expect(isValidResultHash("xyz")).toBe(false);
  });
  it("يرفض دفع مهمة بمعرف مهمة مختلف", () => {
    const payment = {
      identifier: "pay123456",
      user_uid: "u1",
      amount: 0.1,
      direction: "user_to_app",
      metadata: { purpose: "linko_job_payment", jobId: "job-a" },
      status: {},
    };
    expect(
      verifyU2aPayment(payment, {
        paymentId: "pay123456",
        amount: 0.1,
        purpose: "linko_job_payment",
        jobId: "job-b",
        userUid: "u1",
      }).ok,
    ).toBe(false);
  });
});

import { shouldAutoPayout } from "../src/lib/a2u";

describe("الصرف الأوتوماتيكي A2U", () => {
  it("يصرف فقط عند بلوغ الحد الأدنى ووجود البذرة", () => {
    expect(shouldAutoPayout(0.04, 0.01, true)).toBe(true);
    expect(shouldAutoPayout(0.005, 0.01, true)).toBe(false);
    expect(shouldAutoPayout(0.04, 0.01, false)).toBe(false);
    expect(shouldAutoPayout(0, 0.01, true)).toBe(false);
  });
});

describe("الشبكة تحدد العقد المتاحة تلقائيًا", () => {
  it("عقدة بنبض حديث متاحة، والصامتة أطول من TTL ميتة", () => {
    const now = new Date("2026-12-13T16:00:00Z");
    expect(isNodeAvailable(new Date(now.getTime() - 5_000), now)).toBe(true);
    expect(
      isNodeAvailable(new Date(now.getTime() - NODE_TTL_SECONDS * 1000), now),
    ).toBe(true);
    expect(
      isNodeAvailable(new Date(now.getTime() - (NODE_TTL_SECONDS + 1) * 1000), now),
    ).toBe(false);
    expect(isNodeAvailable(null, now)).toBe(false);
    expect(isNodeAvailable("not-a-date", now)).toBe(false);
  });
});
