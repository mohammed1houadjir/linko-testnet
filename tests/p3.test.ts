// اختبارات P3: تسجيل العقد والفلاتر الصلبة والمصدر والفوترة بالقياس

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  benchmarkStability,
  chooseNode,
  DEFAULT_PLANS,
  downtimeCreditPi,
  hardFilterReason,
  meteringChargePi,
  parseWeights,
  sanitizeEnvVars,
  scoreNode,
  validateServerSource,
  type NodeCandidate,
} from "../src/lib/p3-logic";

const plan = DEFAULT_PLANS[1];

function node(overrides: Partial<NodeCandidate> = {}): NodeCandidate {
  return {
    providerId: "p1",
    online: true,
    quarantined: false,
    runtimes: ["containers"],
    probation: false,
    cpuCores: 4,
    ramFreeMb: 4096,
    ramTotalMb: 8192,
    reputation: 100,
    uptime30d: 0.99,
    latencyMs: 50,
    pricePerHourPi: 0.1,
    benchmarkScores: [80, 81, 79],
    runningServers: 0,
    ...overrides,
  };
}

describe("تسجيل عقد P3", () => {
  it("العقدة الأفضل سمعة وزمنًا وسعرًا تفوز", () => {
    const good = node({ providerId: "good" });
    const bad = node({
      providerId: "bad",
      reputation: 40,
      latencyMs: 450,
      pricePerHourPi: 0.4,
      uptime30d: 0.5,
    });
    const { chosen, evaluations } = chooseNode([bad, good], plan);
    expect(chosen?.providerId).toBe("good");
    expect(evaluations[1].breakdown?.total).toBeGreaterThan(
      evaluations[0].breakdown?.total ?? 0,
    );
  });

  it("الفلاتر الصلبة ترفض قبل التسجيل", () => {
    expect(hardFilterReason(node({ online: false }), plan)).toBe("offline");
    expect(hardFilterReason(node({ quarantined: true }), plan)).toBe("quarantined");
    expect(hardFilterReason(node({ runtimes: ["cdn-cache"] }), plan)).toBe(
      "runtime_unsupported",
    );
    expect(hardFilterReason(node({ ramFreeMb: 128 }), plan)).toBe("insufficient_ram");
    expect(hardFilterReason(node({ cpuCores: 0.5 }), plan)).toBe("insufficient_cpu");
    // فترة الاختبار: خطة صغيرة مرفوضة، وأصغر خطة بخادم واحد فقط
    expect(hardFilterReason(node({ probation: true }), plan)).toBe("probation_limit");
    expect(
      hardFilterReason(node({ probation: true, runningServers: 1 }), DEFAULT_PLANS[0]),
    ).toBe("probation_limit");
    expect(hardFilterReason(node({ probation: true }), DEFAULT_PLANS[0])).toBeNull();
  });

  it("لا مرشح صالح يعني لا اختيار وسجل رفض لكل عقدة", () => {
    const { chosen, evaluations } = chooseNode([node({ online: false })], plan);
    expect(chosen).toBeNull();
    expect(evaluations[0].rejected).toBe("offline");
    expect(evaluations[0].breakdown).toBeNull();
  });

  it("استقرار القياس ينخفض مع التشتت والغياب صفر بصدق", () => {
    expect(benchmarkStability([])).toBe(0);
    expect(benchmarkStability([80])).toBe(0.5);
    expect(benchmarkStability([80, 80, 80])).toBe(1);
    expect(benchmarkStability([10, 100, 10])).toBeLessThan(0.6);
  });

  it("أوزان الإعداد تُطبّع لمجموع واحد", () => {
    const weights = parseWeights({
      LINKO_SCORING_WEIGHTS: JSON.stringify({ reputation: 2, latency: 2 }),
    } as unknown as NodeJS.ProcessEnv);
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1);
    expect(weights.reputation).toBeGreaterThan(weights.capacityFit);
    expect(parseWeights({ LINKO_SCORING_WEIGHTS: "not-json" } as unknown as NodeJS.ProcessEnv).reputation).toBe(0.2);
  });

  it("انهيار الدرجة كامل وضمن 0..1", () => {
    const breakdown = scoreNode(node(), plan);
    for (const value of Object.values(breakdown)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });
});

describe("مصدر الخادم وبيئته", () => {
  it("يقبل صورة وGit https وDockerfile ويرفض الخطر", () => {
    expect(validateServerSource("image", "nginx:1.27-alpine")).not.toBeNull();
    expect(validateServerSource("image", "nginx; rm -rf /")).toBeNull();
    expect(validateServerSource("git", "https://github.com/a/b.git")).not.toBeNull();
    expect(validateServerSource("git", "git@github.com:a/b.git")).toBeNull();
    expect(validateServerSource("dockerfile", "FROM node:20\nCMD [\"node\",\"x.js\"]")).not.toBeNull();
    expect(validateServerSource("dockerfile", "FROM x\nCOPY /etc/passwd .")).toBeNull();
    expect(validateServerSource("dockerfile", "RUN echo hi")).toBeNull();
  });

  it("متغيرات البيئة بمفاتيح صالحة فقط", () => {
    expect(sanitizeEnvVars({ PORT: "3000" })).toEqual({ PORT: "3000" });
    expect(sanitizeEnvVars({ "bad-key": "x" })).toBeNull();
    expect(sanitizeEnvVars({ OK: 5 })).toBeNull();
    expect(sanitizeEnvVars(undefined)).toEqual({});
  });
});

describe("فوترة القياس والتعويض", () => {
  it("خصم متناسب مع فترة القياس بسقف ساعة", () => {
    expect(meteringChargePi(0.1, 3600)).toBe(0.1);
    expect(meteringChargePi(0.1, 60)).toBeCloseTo(0.0016667);
    expect(meteringChargePi(0.1, 99999)).toBe(0.1);
    expect(meteringChargePi(0.1, 0)).toBe(0);
  });

  it("تعويض التوقف يساوي تكلفة مدته", () => {
    expect(downtimeCreditPi(0.2, 1800)).toBe(0.1);
  });
});

describe("وكيل الحاويات", () => {
  it("نسخة الوكيل المنشورة تطابق المصدر وتفرض حدود الحاوية", () => {
    const source = readFileSync("agent/linko-agent.mjs", "utf8");
    const published = readFileSync("public/agent/linko-agent.mjs", "utf8");
    expect(published).toBe(source);
    for (const flag of ["--read-only", "--cap-drop", "no-new-privileges", "--pids-limit", "--memory", "--cpus"]) {
      expect(source).toContain(flag);
    }
    expect(source).not.toContain("--privileged");
  });
});
