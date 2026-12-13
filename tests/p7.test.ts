// اختبارات P7: Merkle وتسوية A2U وسمعة وحجز واسترداد SLA وإساءة وحصص
import { describe, expect, it } from "vitest";
import { shouldAutoPayout } from "@/lib/a2u";
import {
  actorHash,
  detectAbuse,
  earningsHoldAmount,
  epochStartFor,
  incompleteA2uAction,
  merkleProof,
  merkleRoot,
  quotaExceeded,
  receiptLeafHash,
  shouldGraduateProbation,
  shouldQuarantine,
  slaRefundPi,
  verifyMerkleProof,
  type ReceiptInput,
} from "@/lib/p7-logic";

function receipt(i: number): ReceiptInput {
  return {
    receiptKey: `balance:${i}`,
    source: "balance_ledger",
    sourceId: String(i),
    kind: "debit",
    amountPi: -0.1 * i,
    actorHash: actorHash("user-1"),
    occurredAt: "2026-12-13T10:15:00.000Z",
    payload: { reference: `compute:${i}` },
  };
}

describe("سجل Merkle", () => {
  it("يثبت كل ورقة في حقبة فردية العدد ويرفض العبث", () => {
    const leaves = [1, 2, 3, 4, 5].map((i) => receiptLeafHash(receipt(i)));
    const root = merkleRoot(leaves);
    for (let i = 0; i < leaves.length; i += 1) {
      expect(verifyMerkleProof(leaves[i], merkleProof(leaves, i), root)).toBe(true);
    }
    const tampered = receiptLeafHash({ ...receipt(1), amountPi: -99 });
    expect(verifyMerkleProof(tampered, merkleProof(leaves, 0), root)).toBe(false);
  });

  it("حقبة فارغة وورقة واحدة حتميتان", () => {
    expect(merkleRoot([])).toMatch(/^[a-f0-9]{64}$/);
    const leaf = receiptLeafHash(receipt(1));
    expect(merkleRoot([leaf])).toBe(leaf);
    expect(verifyMerkleProof(leaf, [], leaf)).toBe(true);
    expect(epochStartFor(new Date("2026-12-13T10:59:59Z")).toISOString())
      .toBe("2026-12-13T10:00:00.000Z");
  });

  it("بصمة الفاعل لا تكشف المعرف الخام", () => {
    expect(actorHash("user-1")).not.toContain("user-1");
    expect(actorHash(null)).toBeNull();
  });
});

describe("تسوية A2U غير المكتملة", () => {
  it("يكمل ذا المعاملة ويرسل المعروف ويلغي المجهول", () => {
    expect(incompleteA2uAction({ transaction: { txid: "abc" } })).toBe("complete");
    expect(incompleteA2uAction({ metadata: { purpose: "linko_worker_payout" } }))
      .toBe("submit_and_complete");
    expect(incompleteA2uAction({ metadata: { purpose: "other" } })).toBe("cancel_unknown");
    expect(incompleteA2uAction({ status: { developer_completed: true } })).toBe("already_done");
  });

  it("الصرف الأوتوماتيكي عند الحد وبوجود بذرة فقط", () => {
    expect(shouldAutoPayout(0.08, 0.01, true)).toBe(true);
    expect(shouldAutoPayout(0.001, 0.01, true)).toBe(false);
    expect(shouldAutoPayout(1, 0.01, false)).toBe(false);
  });
});

describe("سمعة وفترة اختبار وحجز", () => {
  it("يتخرج المزود الموثوق فقط", () => {
    expect(shouldGraduateProbation({ ageHours: 30, reputation: 100,
      successfulProbes: 99, failedProbes: 1 })).toBe(true);
    expect(shouldGraduateProbation({ ageHours: 2, reputation: 100,
      successfulProbes: 99, failedProbes: 1 })).toBe(false);
    expect(shouldGraduateProbation({ ageHours: 30, reputation: 100,
      successfulProbes: 10, failedProbes: 10 })).toBe(false);
  });

  it("يحجر العابث ويحجز نصف مستحقاته بسقفها", () => {
    expect(shouldQuarantine({ reputation: 100, failedChallenges24h: 3, tamperEvents24h: 0 })).toBe(true);
    expect(shouldQuarantine({ reputation: 100, failedChallenges24h: 0, tamperEvents24h: 0 })).toBe(false);
    expect(earningsHoldAmount(0.08)).toBe(0.04);
    expect(earningsHoldAmount(0)).toBe(0);
  });
});

describe("استرداد SLA وإساءة وحصص", () => {
  it("لا استرداد قبل الحد وبعده نسبة مقيدة بالمفوتر", () => {
    expect(slaRefundPi({ billedPi: 1, downtimeSeconds: 900, thresholdSeconds: 900 })).toBe(0);
    expect(slaRefundPi({ billedPi: 1, downtimeSeconds: 3600, thresholdSeconds: 900 })).toBe(0.25);
    expect(slaRefundPi({ billedPi: 0.1, downtimeSeconds: 3600,
      thresholdSeconds: 900, refundPercent: 2 })).toBe(0.1);
  });

  it("يكشف أنماط تعدين وسبام واضحة فقط", () => {
    expect(detectAbuse("run xmrig now")).toBe("mining");
    expect(detectAbuse("send bulk mail")).toBe("spam");
    expect(detectAbuse("hello world")).toBeNull();
    expect(quotaExceeded(5, 5)).toBe(true);
    expect(quotaExceeded(4, 5)).toBe(false);
  });
});
