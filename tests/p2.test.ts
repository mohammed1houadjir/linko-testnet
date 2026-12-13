// اختبارات P2: توقيع الوكيل وحماية الإعادة والقياس وبصمات CDN والـmanifest

import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  benchmarkScore,
  canonicalJson,
  cidOf,
  isFreshTimestamp,
  isValidAssetPath,
  isValidSlug,
  validateManifest,
  verifyAgentSignature,
} from "../src/lib/p2-logic";

describe("توقيع وكيل المزود", () => {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }) as string;

  function envelope(payload: Record<string, unknown>) {
    const base = {
      action: "announce",
      timestamp: Date.now(),
      nonce: "nonce-12345678",
      payload,
    };
    const signature = sign(
      null,
      Buffer.from(canonicalJson(base), "utf8"),
      pair.privateKey,
    ).toString("base64");
    return { ...base, signature };
  }

  it("يقبل توقيعًا صحيحًا ويرفض العبث بالحمولة", () => {
    const signed = envelope({ label: "node-a" });
    expect(verifyAgentSignature(publicKey, signed)).toBe(true);
    expect(
      verifyAgentSignature(publicKey, { ...signed, payload: { label: "node-b" } }),
    ).toBe(false);
  });

  it("يرفض مفتاحًا غير Ed25519 وتوقيعًا تالفًا", () => {
    const signed = envelope({});
    expect(verifyAgentSignature("not-a-key", signed)).toBe(false);
    expect(verifyAgentSignature(publicKey, { ...signed, signature: "AAAA" })).toBe(false);
  });

  it("نافذة الإعادة ترفض الطوابع القديمة", () => {
    const now = Date.now();
    expect(isFreshTimestamp(now, now)).toBe(true);
    expect(isFreshTimestamp(now - 10 * 60 * 1000, now)).toBe(false);
    expect(isFreshTimestamp("now", now)).toBe(false);
  });
});

describe("قياس الأداء", () => {
  it("الأسرع يحرز أعلى والغائب لا يساهم", () => {
    const fast = benchmarkScore({
      cpuMs: 50, ramTotalMb: 16384, diskMbps: 500,
      downMbps: 100, upMbps: 50, latencyMs: 10,
    });
    const slow = benchmarkScore({
      cpuMs: 2000, ramTotalMb: 2048, diskMbps: 20,
      downMbps: 5, upMbps: 2, latencyMs: 200,
    });
    expect(fast).toBeGreaterThan(slow);
    expect(
      benchmarkScore({
        cpuMs: null, ramTotalMb: null, diskMbps: null,
        downMbps: null, upMbps: null, latencyMs: null,
      }),
    ).toBe(0);
  });
});

describe("CDN الموثق", () => {
  it("CID هي بصمة SHA-256 للمحتوى", () => {
    expect(cidOf("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  it("manifest صالحة تُقبل والمكررة أو الخطرة تُرفض", () => {
    const entry = { path: "index.html", cid: cidOf("x"), size: 1, contentType: "text/html" };
    expect(validateManifest({ files: [entry] })).toHaveLength(1);
    expect(validateManifest({ files: [entry, entry] })).toBeNull();
    expect(validateManifest({ files: [{ ...entry, path: "../etc/passwd" }] })).toBeNull();
    expect(validateManifest({ files: [{ ...entry, cid: "zz" }] })).toBeNull();
    expect(validateManifest({ files: [] })).toBeNull();
  });

  it("أسماء المواقع والمسارات مقيدة", () => {
    expect(isValidSlug("my-site1")).toBe(true);
    expect(isValidSlug("My Site")).toBe(false);
    expect(isValidAssetPath("css/main.css")).toBe(true);
    expect(isValidAssetPath("/etc/passwd")).toBe(false);
    expect(isValidAssetPath("a/../b")).toBe(false);
  });

  it("نسخة الوكيل المنشورة تطابق الأصل", () => {
    const source = readFileSync("agent/linko-agent.mjs", "utf8");
    const published = readFileSync("public/agent/linko-agent.mjs", "utf8");
    expect(published).toBe(source);
  });
});
