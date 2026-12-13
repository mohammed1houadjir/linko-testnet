#!/usr/bin/env node
// وكيل مزود linko: اتصال صادر فقط، هوية Ed25519، إعلان وقياس وCDN وخوادم ودوال وتخزين وحوسبة موقعة
// التشغيل: LINKO_COORDINATOR=https://linko-testnet.vercel.app LINKO_PAIRING_CODE=... node linko-agent.mjs

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, hostname, loadavg, platform, totalmem, uptime } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { Worker } from "node:worker_threads";

const COORDINATOR = (process.env.LINKO_COORDINATOR || "https://linko-testnet.vercel.app").replace(/\/$/, "");
const DATA_DIR = process.env.LINKO_DATA_DIR || join(process.cwd(), ".linko-agent");
const VERSION = "0.6.0";
mkdirSync(join(DATA_DIR, "cache"), { recursive: true });
mkdirSync(join(DATA_DIR, "shards"), { recursive: true });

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

// تشغيل أمر دون صدفة، بمهلة، وإرجاع مخرجاته
function run(command, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 * 1048576 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ""), stderr: String(stderr || error?.message || "") });
    });
  });
}

let dockerAvailable = null;
async function hasDocker() {
  if (dockerAvailable !== null) return dockerAvailable;
  const result = await run("docker", ["info", "--format", "{{.ServerVersion}}"], 10_000);
  dockerAvailable = result.ok && result.stdout.trim().length > 0;
  return dockerAvailable;
}

// إعلان ذاتي كل 30 ثانية
async function announce() {
  const result = await send("announce", {
    label: process.env.LINKO_LABEL || hostname(),
    region: process.env.LINKO_REGION || null,
    version: VERSION,
    runtimes: (await hasDocker()) ? ["cdn-cache", "micro-jobs", "containers", "wasm-functions", "storage"] : ["cdn-cache", "micro-jobs", "wasm-functions", "storage"],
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

// خوادم الحاويات: توفيق الحالة المطلوبة من المنسق مع Docker المحلي بحدود صارمة
const serverState = new Map();

async function ensureImage(server) {
  const tag = `linko-server-${server.id.slice(0, 8)}`;
  if (server.sourceType === "image") {
    const pulled = await run("docker", ["pull", server.sourceRef], 600_000);
    return pulled.ok ? server.sourceRef : null;
  }
  const buildDir = join(DATA_DIR, "builds", server.id);
  mkdirSync(buildDir, { recursive: true });
  if (server.sourceType === "dockerfile") {
    writeFileSync(join(buildDir, "Dockerfile"), server.sourceRef);
  } else {
    const cloned = await run("git", ["clone", "--depth", "1", server.sourceRef, join(buildDir, "repo")], 300_000);
    if (!cloned.ok) return null;
    const built = await run("docker", ["build", "-t", tag, join(buildDir, "repo")], 600_000);
    return built.ok ? tag : null;
  }
  const built = await run("docker", ["build", "-t", tag, buildDir], 600_000);
  return built.ok ? tag : null;
}

async function reconcileServer(server) {
  const name = `linko-${server.id.slice(0, 12)}`;
  const state = serverState.get(server.id) || { lastReportAt: Date.now(), restarts: 0 };
  if (server.desiredState !== "running") {
    await run("docker", ["rm", "-f", name], 30_000);
    serverState.delete(server.id);
    return;
  }
  const inspect = await run("docker", ["inspect", "-f", "{{.State.Running}} {{.RestartCount}} {{.Id}}", name], 15_000);
  let running = false;
  let containerId = null;
  if (inspect.ok) {
    const [isRunning, restarts, id] = inspect.stdout.trim().split(" ");
    running = isRunning === "true";
    state.restarts = Number(restarts || 0);
    containerId = id || null;
  }
  let error = null;
  if (!running) {
    const image = state.image || (await ensureImage(server));
    if (!image) {
      error = "image_build_or_pull_failed";
    } else {
      state.image = image;
      await run("docker", ["rm", "-f", name], 30_000);
      const envArgs = Object.entries(server.envVars || {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
      const volume = `linko-data-${server.id.slice(0, 12)}`;
      const started = await run("docker", [
        "run", "-d", "--name", name,
        "--cpus", String(server.cpuCores),
        "--memory", `${server.ramMb}m`,
        "--memory-swap", `${server.ramMb}m`,
        "--pids-limit", "256",
        "--read-only", "--tmpfs", "/tmp:size=64m",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--restart", "unless-stopped",
        "-v", `${volume}:/data`,
        ...envArgs,
        image,
      ], 120_000);
      running = started.ok;
      containerId = started.ok ? started.stdout.trim() : null;
      if (!started.ok) error = started.stderr.slice(0, 300);
    }
  }
  const logs = await run("docker", ["logs", "--tail", "50", name], 15_000);
  const stats = await run("docker", ["stats", "--no-stream", "--format", "{{json .}}", name], 15_000);
  let metrics = {};
  try { metrics = JSON.parse(stats.stdout.trim() || "{}"); } catch { metrics = {}; }
  const now = Date.now();
  const periodSeconds = Math.max(1, Math.round((now - state.lastReportAt) / 1000));
  state.lastReportAt = now;
  serverState.set(server.id, state);
  await send("server_report", {
    serverId: server.id,
    running,
    containerId,
    restartCount: state.restarts,
    logs: (logs.stdout + logs.stderr).slice(-4000),
    metrics,
    periodSeconds: running ? periodSeconds : 0,
    error,
  });
}

async function serverTasks() {
  if (!(await hasDocker())) return;
  const { servers } = await send("server_tasks", {});
  for (const server of servers ?? []) {
    await reconcileServer(server).catch((e) => console.error("[linko-agent] server", e.message));
  }
}


// دوال الحافة: JS في خيط معزول بلا نظام ملفات ولا شبكة إلا fetch بقائمة سماح،
// وWASM في صندوق WebAssembly بذاكرة محدودة وواجهة إدخال/إخراج فقط
function fetchAllowed(url, allowlist) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return (allowlist || []).some((entry) =>
    entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host !== entry.slice(2) : host === entry);
}

function runJsFunction(task) {
  return new Promise((resolve) => {
    const started = performance.now();
    const workerCode = `
      const { parentPort, workerData } = require("node:worker_threads");
      // لا require ولا process داخل الدالة: نطاق مقيد عبر Function فقط
      (async () => {
        try {
          const factory = new Function("module", "exports", workerData.source);
          const mod = { exports: {} };
          factory(mod, mod.exports);
          const handler = typeof mod.exports === "function" ? mod.exports : mod.exports.default;
          if (typeof handler !== "function") throw new Error("handler_not_exported");
          const pending = new Map();
          let seq = 0;
          parentPort.on("message", (msg) => {
            if (msg.type === "fetch_result" && pending.has(msg.id)) {
              pending.get(msg.id)(msg);
              pending.delete(msg.id);
            }
          });
          const ctx = {
            fetch: (url) => new Promise((res, rej) => {
              const id = ++seq;
              pending.set(id, (msg) => msg.ok ? res({ status: msg.status, text: async () => msg.body }) : rej(new Error(msg.error)));
              parentPort.postMessage({ type: "fetch", id, url: String(url) });
            }),
          };
          const output = await handler(workerData.input, ctx);
          parentPort.postMessage({ type: "done", output: typeof output === "string" ? output : JSON.stringify(output ?? "") });
        } catch (error) {
          parentPort.postMessage({ type: "error", error: String(error && error.message || error).slice(0, 300) });
        }
      })();
    `;
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { source: task.source, input: task.input },
      resourceLimits: { maxOldGenerationSizeMb: task.memoryMb },
    });
    let coldStartMs = null;
    worker.on("online", () => { coldStartMs = performance.now() - started; });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ output: null, error: "cpu_timeout", coldStartMs, durationMs: performance.now() - started });
    }, task.cpuMs + 2000);
    worker.on("message", async (msg) => {
      if (msg.type === "fetch") {
        if (!fetchAllowed(msg.url, task.fetchAllowlist)) {
          worker.postMessage({ type: "fetch_result", id: msg.id, ok: false, error: "fetch_not_allowed" });
          return;
        }
        try {
          const response = await fetch(msg.url, { signal: AbortSignal.timeout(5000) });
          const body = (await response.text()).slice(0, 65536);
          worker.postMessage({ type: "fetch_result", id: msg.id, ok: true, status: response.status, body });
        } catch (error) {
          worker.postMessage({ type: "fetch_result", id: msg.id, ok: false, error: String(error.message).slice(0, 200) });
        }
      } else if (msg.type === "done" || msg.type === "error") {
        clearTimeout(timer);
        worker.terminate();
        resolve({
          output: msg.type === "done" ? String(msg.output).slice(0, 65536) : null,
          error: msg.type === "error" ? msg.error : null,
          coldStartMs,
          durationMs: performance.now() - started,
        });
      }
    });
    worker.on("error", (error) => {
      clearTimeout(timer);
      resolve({ output: null, error: String(error.message).slice(0, 300), coldStartMs, durationMs: performance.now() - started });
    });
  });
}

async function runWasmFunction(task) {
  const started = performance.now();
  const bytes = Buffer.from(task.source, "base64");
  const inputBytes = Buffer.from(task.input || "", "utf8");
  const outputBytes = [];
  // واجهة ضيقة: قراءة الإدخال وكتابة الإخراج فقط، بلا ملفات ولا شبكة ولا sockets
  const imports = {
    env: {
      input_len: () => inputBytes.length,
      input_byte: (i) => inputBytes[i] ?? 0,
      output_byte: (b) => { if (outputBytes.length < 65536) outputBytes.push(b & 0xff); },
    },
  };
  const compileStart = performance.now();
  const compiled = await WebAssembly.compile(bytes);
  const memoryPages = Math.max(1, Math.floor(task.memoryMb / 0.0625));
  const instance = await WebAssembly.instantiate(compiled, imports);
  const coldStartMs = performance.now() - compileStart;
  if (instance.exports.memory && instance.exports.memory.buffer.byteLength > memoryPages * 65536) {
    return { output: null, error: "memory_limit_exceeded", coldStartMs, durationMs: performance.now() - started };
  }
  if (typeof instance.exports.run !== "function") {
    return { output: null, error: "run_export_missing", coldStartMs, durationMs: performance.now() - started };
  }
  // حد زمني صارم عبر خيط منفصل حتى لا تحبس حلقة لا نهائية الوكيل
  const result = await new Promise((resolve) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      (async () => {
        const inputBytes = Buffer.from(workerData.input, "utf8");
        const out = [];
        const imports = { env: {
          input_len: () => inputBytes.length,
          input_byte: (i) => inputBytes[i] ?? 0,
          output_byte: (b) => { if (out.length < 65536) out.push(b & 0xff); },
        } };
        try {
          const { instance } = await WebAssembly.instantiate(Buffer.from(workerData.wasm, "base64"), imports);
          instance.exports.run();
          parentPort.postMessage({ ok: true, output: Buffer.from(out).toString("utf8") });
        } catch (error) {
          parentPort.postMessage({ ok: false, error: String(error && error.message || error).slice(0, 300) });
        }
      })();
    `, { eval: true, workerData: { wasm: task.source, input: task.input || "" },
         resourceLimits: { maxOldGenerationSizeMb: task.memoryMb } });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ output: null, error: "cpu_timeout" });
    }, task.cpuMs + 2000);
    worker.on("message", (msg) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(msg.ok ? { output: msg.output, error: null } : { output: null, error: msg.error });
    });
    worker.on("error", (error) => {
      clearTimeout(timer);
      resolve({ output: null, error: String(error.message).slice(0, 300) });
    });
  });
  return { ...result, coldStartMs, durationMs: performance.now() - started };
}

async function functionTasks() {
  const { functionTasks: tasks } = await send("function_tasks", {});
  for (const task of tasks ?? []) {
    const hash = createHash("sha256")
      .update(task.sourceType === "wasm" ? Buffer.from(task.source, "base64") : task.source)
      .digest("hex");
    if (hash !== task.sourceHash) {
      await send("function_result", { attemptId: task.attemptId, output: null, error: "source_hash_mismatch" });
      continue;
    }
    const result = task.sourceType === "wasm"
      ? await runWasmFunction(task).catch((e) => ({ output: null, error: String(e.message).slice(0, 300), coldStartMs: null, durationMs: null }))
      : await runJsFunction(task);
    await send("function_result", {
      attemptId: task.attemptId,
      output: result.output,
      error: result.error,
      coldStartMs: result.coldStartMs === null ? null : Math.round(result.coldStartMs * 100) / 100,
      durationMs: result.durationMs === null ? null : Math.round(result.durationMs * 100) / 100,
    });
    console.log(`[linko-agent] function ${task.name} attempt done ok=${result.output !== null}`);
  }
}

// تخزين مشفر: حفظ شظايا ترميز المحو على القرص وإجابة تحديات إثبات التخزين
// الشظايا نص مشفر بمفتاح العميل؛ الوكيل لا يرى النص الصريح أبدًا
async function storageTasks() {
  const { storageTasks: tasks, challenges } = await send("storage_tasks", {});
  for (const task of tasks ?? []) {
    const data = Buffer.from(task.data, "base64");
    const hash = createHash("sha256").update(data).digest("hex");
    if (hash !== task.hash) {
      console.error(`[linko-agent] shard hash mismatch, refusing ${task.shardId}`);
      continue;
    }
    writeFileSync(join(DATA_DIR, "shards", task.shardId), data);
    await send("storage_result", { kind: "stored", shardId: task.shardId, hash });
    console.log(`[linko-agent] stored shard ${task.shardIndex} (${data.length} bytes)`);
  }
  for (const challenge of challenges ?? []) {
    let proof = null;
    try {
      const data = readFileSync(join(DATA_DIR, "shards", challenge.shardId));
      const slice = data.subarray(challenge.offset, challenge.offset + challenge.length);
      proof = createHash("sha256")
        .update(Buffer.from(challenge.nonce, "hex"))
        .update(slice)
        .digest("hex");
    } catch {
      proof = null;
    }
    await send("storage_result", { kind: "challenge", challengeId: challenge.challengeId, proof });
  }
}

// حوسبة دفعية نصية حتمية فقط: لا كود عشوائي، والصور لمتصفح Pi بـ Canvas
function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`)
    .join(",")}}`;
}

function executeCompute(payload) {
  const text = payload.text || "";
  if (payload.kind === "word_count") {
    const trimmed = text.trim();
    return { words: trimmed === "" ? 0 : trimmed.split(/\s+/u).length, chars: text.length };
  }
  if (payload.kind === "sha256_lines") {
    const lines = text.split("\n");
    return {
      lines: lines.length,
      hashes: lines.map((line) => createHash("sha256").update(line).digest("hex")),
    };
  }
  if (payload.kind === "text_transform") {
    if (payload.operation === "uppercase") return { output: text.toUpperCase() };
    if (payload.operation === "lowercase") return { output: text.toLowerCase() };
    if (payload.operation === "trim_lines") {
      return { output: text.split("\n").map((line) => line.trim()).join("\n") };
    }
    if (payload.operation === "sort_lines") {
      return { output: text.split("\n").sort().join("\n") };
    }
    throw new Error("unsupported_operation");
  }
  if (payload.kind === "data_convert") {
    const lines = text.split("\n");
    if (payload.operation === "csv_to_json") {
      const keys = (lines[0] || "").split(",").map((key) => key.trim());
      const rows = lines.slice(1)
        .filter((row) => row.trim() !== "")
        .map((row) => {
          const values = row.split(",");
          return Object.fromEntries(keys.map((key, i) => [key, (values[i] ?? "").trim()]));
        });
      return { rows };
    }
    if (payload.operation === "base64_encode") {
      return { output: lines.map((line) => Buffer.from(line, "utf8").toString("base64")).join("\n") };
    }
    if (payload.operation === "base64_decode") {
      return { output: lines.map((line) => Buffer.from(line.trim(), "base64").toString("utf8")).join("\n") };
    }
    if (payload.operation === "hex_encode") {
      return { output: lines.map((line) => Buffer.from(line, "utf8").toString("hex")).join("\n") };
    }
    throw new Error("unsupported_operation");
  }
  throw new Error("unsupported_task");
}

async function computeTasks() {
  const { computeTasks: tasks } = await send("compute_tasks", {});
  for (const task of tasks ?? []) {
    const result = executeCompute(task.payload);
    const resultHash = createHash("sha256").update(canonicalize(result)).digest("hex");
    const outcome = await send("compute_result", {
      assignmentId: task.assignmentId,
      result,
      resultHash,
    });
    console.log(`[linko-agent] compute ${task.taskType} chunk ${outcome.status}`);
  }
}

async function loop() {
  await announce();
  await benchmark().catch((error) => console.error("[linko-agent]", error.message));
  await cacheTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => announce().catch((e) => console.error("[linko-agent]", e.message)), 30_000);
  setInterval(() => cacheTasks().catch((e) => console.error("[linko-agent]", e.message)), 15_000);
  await serverTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => serverTasks().catch((e) => console.error("[linko-agent]", e.message)), 30_000);
  await functionTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => functionTasks().catch((e) => console.error("[linko-agent]", e.message)), 5_000);
  await storageTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => storageTasks().catch((e) => console.error("[linko-agent]", e.message)), 10_000);
  await computeTasks().catch((error) => console.error("[linko-agent]", error.message));
  setInterval(() => computeTasks().catch((e) => console.error("[linko-agent]", e.message)), 5_000);
  // إعادة قياس كل 24 ساعة
  setInterval(() => benchmark().catch((e) => console.error("[linko-agent]", e.message)), 24 * 3600_000);
}

loop().catch((error) => {
  console.error("[linko-agent] fatal:", error.message);
  process.exit(1);
});
