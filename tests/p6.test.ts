// اختبارات P6: حوسبة دفعية موسعة وتقدم واسترداد وتطابق وكيل

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_TASK_TYPES,
  canonicalJson,
  convertData,
  failureRefundPi,
  jobProgressPercent,
  transformText,
  validateAndChunkJob,
} from "../src/lib/compute-logic";

describe("تحويل نصي وبيانات حتمي", () => {
  it("يحول النص بالعمليات المسموحة فقط", () => {
    expect(transformText("aBc\n d ", "uppercase")).toBe("ABC\n D ");
    expect(transformText("AbC", "lowercase")).toBe("abc");
    expect(transformText("  a  \n b", "trim_lines")).toBe("a\nb");
    expect(transformText("b\na", "sort_lines")).toBe("a\nb");
    expect(() => transformText("x", "run_code")).toThrow();
  });
  it("يحول البيانات base64 وhex وCSV", () => {
    expect(convertData("hi", "base64_encode")).toEqual({ output: "aGk=" });
    expect(convertData("aGk=", "base64_decode")).toEqual({ output: "hi" });
    expect(convertData("hi", "hex_encode")).toEqual({ output: "6869" });
    expect(convertData("name,age\nmo,3", "csv_to_json")).toEqual({
      rows: [{ name: "mo", age: "3" }],
    });
  });
  it("يرفض عملية غير مسموحة وbase64 تالفًا", () => {
    expect(
      validateAndChunkJob("text_transform", { text: "x", operation: "eval" }).ok,
    ).toBe(false);
    expect(
      validateAndChunkJob("data_convert", {
        text: "!!!",
        operation: "base64_decode",
      }).ok,
    ).toBe(false);
  });
  it("كل قطعة CSV تحمل العناوين حتى تكون مستقلة", () => {
    const rows = Array.from({ length: 300 }, (_, i) => `n${i},${i}`).join("\n");
    const result = validateAndChunkJob("data_convert", {
      text: `name,age\n${rows}`,
      operation: "csv_to_json",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.micros.length).toBeGreaterThan(1);
      expect(result.micros.every((m) => m.text?.startsWith("name,age\n"))).toBe(true);
    }
  });
  it("يقبل ضغط صورة بمستويات ألوان محدودة ويرفض خارجها", () => {
    const image = "data:image/png;base64,iVBORw0KGgo=";
    expect(
      validateAndChunkJob("image_compress", {
        imageDataUrl: image,
        targetWidth: 128,
        colorLevels: 16,
      }).ok,
    ).toBe(true);
    expect(
      validateAndChunkJob("image_compress", {
        imageDataUrl: image,
        targetWidth: 128,
        colorLevels: 2,
      }).ok,
    ).toBe(false);
  });
});

describe("تقدم واسترداد وبصمة حتمية", () => {
  it("التقدم من القطع الموثقة فقط", () => {
    expect(jobProgressPercent(0, 0)).toBe(0);
    expect(jobProgressPercent(1, 4)).toBe(25);
    expect(jobProgressPercent(4, 4)).toBe(100);
    expect(jobProgressPercent(9, 4)).toBe(100);
  });
  it("الاسترداد نسبي ولا يتجاوز السعر", () => {
    expect(failureRefundPi(0.1, 1, 4)).toBe(0.025);
    expect(failureRefundPi(0.1, 4, 4)).toBe(0.1);
    expect(failureRefundPi(0.1, 0, 4)).toBe(0);
  });
  it("البصمة لا تعتمد على ترتيب المفاتيح", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });
  it("الوكيل ينفذ النصي فقط والصور للمتصفح", () => {
    expect(AGENT_TASK_TYPES).toContain("data_convert");
    expect(AGENT_TASK_TYPES).not.toContain("image_compress");
  });
});

describe("وكيل P6 المنشور", () => {
  it("النسخة المنشورة مطابقة للمصدر وتحمل حوسبة دفعية", () => {
    const source = readFileSync("agent/linko-agent.mjs", "utf8");
    const published = readFileSync("public/agent/linko-agent.mjs", "utf8");
    expect(published).toBe(source);
    expect(source).toContain('const VERSION = "0.6.0"');
    expect(source).toContain("compute_tasks");
    expect(source).toContain("executeCompute");
  });
});
