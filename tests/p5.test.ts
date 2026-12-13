// اختبارات P5: تشفير العميل وترميز المحو وتوظيف الشظايا وإثبات التخزين

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  challengeProof,
  decodeShards,
  decryptObject,
  encodeShards,
  encryptObject,
  generateStorageKey,
  importStorageKey,
  isValidObjectKey,
  selectShardProviders,
  shardHash,
  storageChargePi,
  type StorageCandidate,
} from "../src/lib/p5-logic";

describe("تشفير AES-GCM من جانب العميل", () => {
  it("يشفر ويفك بالمفتاح نفسه، ويفشل بمفتاح آخر", async () => {
    const { key, exported } = await generateStorageKey();
    const plain = new TextEncoder().encode("بيانات سرية للعميل فقط");
    const { cipher, iv } = await encryptObject(key, plain);
    expect(Buffer.from(cipher).includes(Buffer.from(plain))).toBe(false);
    const imported = await importStorageKey(exported);
    expect(await decryptObject(imported, cipher, iv)).toEqual(plain);
    const other = await generateStorageKey();
    await expect(decryptObject(other.key, cipher, iv)).rejects.toThrow();
  });
});

describe("ترميز محو Reed-Solomon ‏10+6", () => {
  it("يسترجع البيانات من أي 10 شظايا بعد فقد 6", () => {
    const data = new Uint8Array(10_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 37 + 11) % 256;
    const shards = encodeShards(data);
    expect(shards).toHaveLength(16);
    // فقد أول 6 شظايا بيانات والاكتفاء بالباقي
    const survivors = new Map(shards.slice(6).map((s, i) => [i + 6, s]));
    expect(decodeShards(survivors, data.length)).toEqual(data);
    // فقد شظايا متفرقة من البيانات والتكافؤ
    const scattered = new Map(
      shards.map((s, i) => [i, s] as const).filter(([i]) => ![0, 3, 7, 10, 13, 15].includes(i)),
    );
    expect(decodeShards(scattered, data.length)).toEqual(data);
  });

  it("يسترجع كائنًا صغيرًا ويرفض نقص الشظايا عن 10", () => {
    const data = new TextEncoder().encode("x");
    const shards = encodeShards(data);
    const nine = new Map(shards.slice(0, 9).map((s, i) => [i, s]));
    expect(() => decodeShards(nine, data.length)).toThrow("insufficient_shards");
    const ten = new Map(shards.slice(6).map((s, i) => [i + 6, s]));
    expect(decodeShards(ten, data.length)).toEqual(data);
  });
});

function candidate(overrides: Partial<StorageCandidate>): StorageCandidate {
  return {
    providerId: "p1",
    online: true,
    quarantined: false,
    runtimes: ["storage"],
    reputation: 100,
    region: "dz",
    ownerId: "owner1",
    score: 0.9,
    ...overrides,
  };
}

describe("توظيف الشظايا", () => {
  it("لا شظيتين عند المزود نفسه ويفضل مالكًا ومنطقة مختلفين", () => {
    const chosen = selectShardProviders(
      [
        candidate({ providerId: "a", score: 0.95 }),
        candidate({ providerId: "b", score: 0.94 }),
        candidate({ providerId: "c", score: 0.8, region: "fr", ownerId: "owner2" }),
        candidate({ providerId: "d", score: 0.7, region: "eg", ownerId: "owner3" }),
      ],
      3,
    );
    expect(new Set(chosen).size).toBe(3);
    expect(chosen).toEqual(["a", "c", "d"]);
  });

  it("يستبعد غير المتصل والمحظور ومن لا يدعم التخزين والمستثنى", () => {
    const chosen = selectShardProviders(
      [
        candidate({ providerId: "off", online: false }),
        candidate({ providerId: "bad", quarantined: true }),
        candidate({ providerId: "no-runtime", runtimes: ["cdn-cache"] }),
        candidate({ providerId: "excluded" }),
        candidate({ providerId: "ok", region: "fr", ownerId: "owner2" }),
      ],
      4,
      new Set(["excluded"]),
    );
    expect(chosen).toEqual(["ok"]);
  });
});

describe("إثبات التخزين والفوترة والتحقق", () => {
  it("الإثبات يرتبط بالـnonce والمقطع معًا", () => {
    const slice = new TextEncoder().encode("shard-bytes");
    const proof = challengeProof("aabbccdd", slice);
    expect(proof).toBe(challengeProof("aabbccdd", slice));
    expect(proof).not.toBe(challengeProof("11223344", slice));
    expect(proof).not.toBe(
      challengeProof("aabbccdd", new TextEncoder().encode("other-bytes")),
    );
    expect(shardHash(slice)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("رسم الرفع بحسب الحجم وبحد أدنى", () => {
    expect(storageChargePi(1024 * 1024, 0.01)).toBe(0.01);
    expect(storageChargePi(10, 0.01)).toBe(0.001);
    expect(storageChargePi(2 * 1024 * 1024, 0.01)).toBe(0.02);
  });

  it("مفاتيح الكائنات الآمنة فقط", () => {
    expect(isValidObjectKey("docs/report.pdf")).toBe(true);
    expect(isValidObjectKey("../secret")).toBe(false);
    expect(isValidObjectKey("/abs")).toBe(false);
    expect(isValidObjectKey("")).toBe(false);
  });

  it("نسخة الوكيل المنشورة تطابق المصدر وتحمل runtime التخزين", () => {
    const source = readFileSync("agent/linko-agent.mjs", "utf8");
    const published = readFileSync("public/agent/linko-agent.mjs", "utf8");
    expect(published).toBe(source);
    expect(source).toContain('"storage"');
    expect(source).toContain("storage_tasks");
  });
});
