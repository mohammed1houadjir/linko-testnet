// اختبارات P4: توجيه بالأقرب، تصويت موثق، قائمة سماح، فوترة، تحقق WASM
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decideVotes,
  initialAttempts,
  invocationChargePi,
  isFetchAllowed,
  isWasmModule,
  parseFunctionPrice,
  rankFunctionNodes,
  sanitizeAllowlist,
  sanitizeLimits,
} from "../src/lib/p4-logic";

describe("توجيه دوال الحافة", () => {
  it("يرتب بالأقرب زمن استجابة ويستبعد غير السليم", () => {
    const ranked = rankFunctionNodes([
      { providerId: "a", online: true, quarantined: false, runtimes: ["wasm-functions"], latencyMs: 80, reputation: 100 },
      { providerId: "b", online: true, quarantined: false, runtimes: ["wasm-functions"], latencyMs: 20, reputation: 90 },
      { providerId: "c", online: false, quarantined: false, runtimes: ["wasm-functions"], latencyMs: 5, reputation: 100 },
      { providerId: "d", online: true, quarantined: true, runtimes: ["wasm-functions"], latencyMs: 5, reputation: 100 },
      { providerId: "e", online: true, quarantined: false, runtimes: ["cdn-cache"], latencyMs: 5, reputation: 100 },
    ]);
    expect(ranked.map((n) => n.providerId)).toEqual(["b", "a"]);
  });

  it("عدد المحاولات بحسب الوضع والفحص العشوائي", () => {
    expect(initialAttempts("verified", 0.99)).toBe(2);
    expect(initialAttempts("fast", 0.99)).toBe(1);
    expect(initialAttempts("fast", 0.01)).toBe(2);
  });
});

describe("تصويت الوضع الموثق", () => {
  it("أغلبية بصمتين تحسم وتعرّف الكاذب", () => {
    const decision = decideVotes("verified", [
      { providerId: "a", outputHash: "x", spotCheck: false },
      { providerId: "b", outputHash: "y", spotCheck: false },
      { providerId: "c", outputHash: "x", spotCheck: false },
    ]);
    expect(decision.decided).toBe(true);
    expect(decision.winningHash).toBe("x");
    expect(decision.losers).toEqual(["b"]);
  });

  it("تعادل أول صوتين يطلب محاولة حاسمة", () => {
    const decision = decideVotes("verified", [
      { providerId: "a", outputHash: "x", spotCheck: false },
      { providerId: "b", outputHash: "y", spotCheck: false },
    ]);
    expect(decision.decided).toBe(false);
    expect(decision.needTiebreak).toBe(true);
  });

  it("سريع: الأساسي يحسم والفحص المخالف كاذب", () => {
    const decision = decideVotes("fast", [
      { providerId: "a", outputHash: "x", spotCheck: false },
      { providerId: "b", outputHash: "y", spotCheck: true },
    ]);
    expect(decision.winningHash).toBe("x");
    expect(decision.losers).toEqual(["b"]);
  });
});

describe("قائمة سماح fetch والحدود والفوترة", () => {
  it("ينقي المضيفين ويرفض غير الصالح", () => {
    expect(sanitizeAllowlist("api.example.com, *.cdn.example.org")).toEqual([
      "api.example.com",
      "*.cdn.example.org",
    ]);
    expect(sanitizeAllowlist("https://evil.com/path")).toBeNull();
    expect(sanitizeAllowlist("")).toEqual([]);
  });

  it("يسمح بالمطابق فقط عبر https", () => {
    const list = ["api.example.com", "*.cdn.example.org"];
    expect(isFetchAllowed("https://api.example.com/x", list)).toBe(true);
    expect(isFetchAllowed("https://a.cdn.example.org/x", list)).toBe(true);
    expect(isFetchAllowed("https://cdn.example.org/x", list)).toBe(false);
    expect(isFetchAllowed("http://api.example.com/x", list)).toBe(false);
    expect(isFetchAllowed("https://evil.com/x", list)).toBe(false);
  });

  it("يقص الحدود ورسم الموثق مضاعف", () => {
    expect(sanitizeLimits(999999, 999999)).toEqual({ cpuMs: 5000, memoryMb: 256 });
    expect(sanitizeLimits(undefined, undefined)).toEqual({ cpuMs: 1000, memoryMb: 64 });
    expect(invocationChargePi(0.001, "fast")).toBe(0.001);
    expect(invocationChargePi(0.001, "verified")).toBe(0.002);
    expect(parseFunctionPrice(undefined)).toBe(0.001);
    expect(parseFunctionPrice("bad")).toBe(0.001);
  });

  it("يتحقق من بصمة وحدة WASM", () => {
    expect(isWasmModule(Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]))).toBe(true);
    expect(isWasmModule(Buffer.from("not wasm"))).toBe(false);
  });
});

describe("وكيل P4", () => {
  it("النسخة المنشورة مطابقة للمصدر وتعلن runtime الدوال", () => {
    const source = readFileSync("agent/linko-agent.mjs", "utf8");
    const published = readFileSync("public/agent/linko-agent.mjs", "utf8");
    expect(published).toBe(source);
    expect(source).toContain("wasm-functions");
    expect(source).toContain("function_tasks");
  });
});
