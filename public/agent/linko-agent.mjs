#!/usr/bin/env node
// وكيل مزود linko: اتصال صادر فقط، هوية Ed25519، إعلان وقياس وتخزين CDN موقعة
// التشغيل: LINKO_COORDINATOR=https://linko-testnet.vercel.app LINKO_PAIRING_CODE=... node linko-agent.mjs

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, hostname, loadavg, platform, totalmem, uptime } from "node:os";
import { join } from "node:path";

const COORDINATOR = (process.env.LINKO_COORDINATOR || "https://linko-testnet.vercel.app").replace(/\/$/, "");
const DATA_DIR = process.env.LINKO_DATA_DIR || join(process.cwd(), ".linko-agent");
const VERSION = "0.2.0";
mkdirSync(join(DATA_DIR, "cache"), { recursive: true });

// هوية دائمة: زوج مفاتيح يُولد مرة ويُحفظ محليًا فقط
const keyPath = join(DATA_DIR, "identity.json");
let identity;
if (existsSync(keyPath)) {
  identity = JSON.parse(readFileSync(keyPath, "utf8"));
} else {
  const pair = generateKeyPairSync("ed25519");
  identity = {
    publicKey: pair.publicKey.export({ type: "spki", format: "pem" }),
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  writeFileSync(keyPath, JSON.stringify(identity), { mode: 0o600 });
}

// تسلسل JSON حتمي مطابق للمنسق
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// إرسال رسالة موقعة مع nonce وطابع زمني ضد إعادة التشغيل
async function send(action, payload) {
  const envelope = {
    action,
    timestamp: Date.now(),
    nonce: randomBytes(16).toString("hex"),
    payload,
  };
  const signature = sign(
    null,
    Buffer.from(canonicalJson(envelope), "utf8"),
    identity.privateKey,
  ).toString("base64");
  const response = await fetch(`${COORDINATOR}/api/agent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...envelope, signature, publicKey: identity.publicKey }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${action} failed: ${data.error || response.status}`);
  return data;
}

// مواصفات حقيقية من نظام التشغيل
function specs() {
  return {
    hostname: hostname(),
    platform: platform(),
    cpuModel: cpus()[0]?.model ?? null,
    cpuCores: cpus().length,
    ramTotalMb: Math.round(totalmem() / 1048576),
  };
}

// إعلان ذاتي كل 30 ثانية
async function announce() {
  const result = await send("announce", {
    label: process.env.LINKO_LABEL || hostname(),
    region: process.env.LINKO_REGION || null,
    version: VERSION,
    runtimes: ["cdn-cache", "micro-jobs"],
    specs: specs(),
    load: { load1: loadavg()[0], ramFreeMb: Math.round(freemem() / 1048576) },
    uptimeSeconds: Math.floor(uptime()),
    pairingCode: process.env.LINKO_PAIRING_CODE || undefined,
  });
  console.log(`[linko-agent] announced provider=${result.providerId} linked=${result.ownerLinked}`);
}

// قياس أداء حقيقي: معالج بحمل حتمي، قرص، نطاق، زمن استجابة
async function benchmark() {
  const cpuStart = performance.now();
  let digest = Buffer.alloc(32);
  for (let i = 0; i < 20000; i += 1) {
    digest = createHash("sha256").update(digest).update(String(i)).digest();
  }
  const cpuMs = performance.now() - cpuStart;

  const diskPath = join(DATA_DIR, "disk-bench.bin");
  const chunk = Buffer.alloc(4 * 1048576, 7);
  const diskStart = performance.now();
  writeFileSync(diskPath, chunk);
  readFileSync(diskPath);
  const diskMbps = 8 / ((performance.now() - diskStart) / 1000);

  const latencyStart = performance.now();
  await fetch(`${COORDINATOR}/api/health`);
  const latencyMs = performance.now() - latencyStart;

  const bytes = 262144;
  const downStart = performance.now();
  const down = await fetch(`${COORDINATOR}/api/agent/bandwidth?bytes=${bytes}`);
  await down.arrayBuffer();
  const downMbps = (bytes * 8) / 1e6 / ((performance.now() - downStart) / 1000);

  const upStart = performance.now();
  await fetch(`${COORDINATOR}/api/agent/bandwidth`, {
    method: "POST",
    body: new Uint8Array(bytes),
  });
  const upMbps = (bytes * 8) / 1e6 / ((performance.now() - upStart) / 1000);

  const result = await send("benchmark", {
    cpuMs: Math.round(cpuMs * 100) / 100,
    ramTotalMb: Math.round(totalmem() / 1048576),
    ramFreeMb: Math.round(freemem() / 1048576),
    diskMbps: Math.round(diskMbps * 100) / 100,
    downMbps: Math.round(downMbps * 100) / 100,
    upMbps: Math.round(upMbps * 100) / 100,
    latencyMs: Math.round(latencyMs * 100) / 100,
  });
  console.log(`[linko-agent] benchmark score=${result.score}`);
}

// سحب أصول CDN باتصال صادر، التحقق من بصمتها، تخزينها وإيصال موقّع
async function cacheTasks() {
  const { tasks } = await send("tasks", {});
  for (const task of tasks ?? []) {
    const response = await fetch(`${COORDINATOR}/api/asset/${task.cid}`);
    if (!response.ok) continue;
    const data = Buffer.from(await response.arrayBuffer());
    const cid = createHash("sha256").update(data).digest("hex");
    if (cid !== task.cid) {
      console.error(`[linko-agent] cid mismatch, refusing ${task.cid}`);
      continue;
    }
    writeFileSync(join(DATA_DIR, "cache", task.cid), data);
    await send("receipt", { cid: task.cid, kind: "cached" });
    console.log(`[linko-agent] cached ${task.cid} (${data.length} bytes)`);
  }
}

async function loop() {
  await announce();
  await benchmark().catch((error) => console.error("[linko-agent]", error.message));
  await cacheTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => announce().catch((e) => console.error("[linko-agent]", e.message)), 30_000);
  setInterval(() => cacheTasks().catch((e) => console.error("[linko-agent]", e.message)), 15_000);
  // إعادة قياس كل 24 ساعة
  setInterval(() => benchmark().catch((e) => console.error("[linko-agent]", e.message)), 24 * 3600_000);
}

loop().catch((error) => {
  console.error("[linko-agent] fatal:", error.message);
  process.exit(1);
});
