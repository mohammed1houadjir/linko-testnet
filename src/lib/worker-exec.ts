// تنفيذ مهام العامل الحتمية داخل Web Worker مع بصمة SHA-256 للنتيجة

export interface WorkerAssignment {
  assignmentId: string;
  microJobId: string;
  taskType: string;
  payload: {
    kind: string;
    text?: string;
    imageDataUrl?: string;
    targetWidth?: number;
    operation?: string;
    colorLevels?: number;
  };
  expiresAt: string;
}

export interface WorkerOutcome {
  result: Record<string, unknown>;
  resultHash: string;
}

// كود العامل: أنواع مسموحة فقط، لا تنفيذ كود قادم من الشبكة أبدًا
const WORKER_CODE = `
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function sha256Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
self.onmessage = async (event) => {
  const { payload } = event.data;
  try {
    let result;
    if (payload.kind === "word_count") {
      const text = payload.text || "";
      const trimmed = text.trim();
      result = { words: trimmed === "" ? 0 : trimmed.split(/\\s+/u).length, chars: text.length };
    } else if (payload.kind === "sha256_lines") {
      const lines = (payload.text || "").split("\\n");
      const hashes = [];
      for (const line of lines) hashes.push(await sha256Hex(line));
      result = { lines: lines.length, hashes };
    } else if (payload.kind === "text_transform") {
      const text = payload.text || "";
      let output;
      if (payload.operation === "uppercase") output = text.toUpperCase();
      else if (payload.operation === "lowercase") output = text.toLowerCase();
      else if (payload.operation === "trim_lines") output = text.split("\n").map((l) => l.trim()).join("\n");
      else if (payload.operation === "sort_lines") output = text.split("\n").sort().join("\n");
      else throw new Error("unsupported_operation");
      result = { output };
    } else if (payload.kind === "data_convert") {
      const lines = (payload.text || "").split("\n");
      if (payload.operation === "csv_to_json") {
        const keys = (lines[0] || "").split(",").map((k) => k.trim());
        const rows = lines.slice(1).filter((r) => r.trim() !== "").map((row) => {
          const values = row.split(",");
          const obj = {};
          keys.forEach((key, i) => { obj[key] = (values[i] ?? "").trim(); });
          return obj;
        });
        result = { rows };
      } else if (payload.operation === "base64_encode" || payload.operation === "base64_decode" || payload.operation === "hex_encode") {
        const output = lines.map((line) => {
          if (payload.operation === "base64_encode") {
            const bytes = new TextEncoder().encode(line);
            let bin = "";
            bytes.forEach((b) => { bin += String.fromCharCode(b); });
            return btoa(bin);
          }
          if (payload.operation === "base64_decode") {
            const bin = atob(line.trim());
            const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
            return new TextDecoder().decode(bytes);
          }
          return [...new TextEncoder().encode(line)].map((b) => b.toString(16).padStart(2, "0")).join("");
        }).join("\n");
        result = { output };
      } else {
        throw new Error("unsupported_operation");
      }
    } else if (payload.kind === "image_resize" || payload.kind === "image_compress") {
      const blob = await (await fetch(payload.imageDataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const targetWidth = payload.targetWidth;
      const targetHeight = Math.max(1, Math.round(bitmap.height * targetWidth / bitmap.width));
      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
      const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
      const pixels = imageData.data;
      // ضغط حتمي: تكميم ألوان كل قناة لمستويات ثابتة قبل البصمة
      if (payload.kind === "image_compress") {
        const levels = payload.colorLevels || 16;
        const step = 255 / (levels - 1);
        for (let i = 0; i < pixels.length; i += 4) {
          for (let c = 0; c < 3; c += 1) {
            pixels[i + c] = Math.round(Math.round(pixels[i + c] / step) * step);
          }
        }
      }
      result = {
        width: targetWidth,
        height: targetHeight,
        pixelSha256: await sha256Bytes(pixels),
      };
    } else {
      throw new Error("unsupported_task");
    }
    const canonicalize = (v) => {
      if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
      if (Array.isArray(v)) return "[" + v.map(canonicalize).join(",") + "]";
      return "{" + Object.entries(v).filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => JSON.stringify(k) + ":" + canonicalize(x)).join(",") + "}";
    };
    const canonical = canonicalize(result);
    self.postMessage({ ok: true, result, resultHash: await sha256Hex(canonical) });
  } catch (error) {
    self.postMessage({ ok: false, error: String(error && error.message || error) });
  }
};
`;

// تشغيل قطعة واحدة في عامل ويب مؤقت مع مهلة صارمة
export function executeAssignment(
  assignment: WorkerAssignment,
  timeoutMs: number = 60_000,
): Promise<WorkerOutcome> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([WORKER_CODE], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    const timer = window.setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(url);
      reject(new Error("worker_timeout"));
    }, timeoutMs);
    worker.onmessage = (event: MessageEvent) => {
      window.clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      const data = event.data as {
        ok: boolean;
        result?: Record<string, unknown>;
        resultHash?: string;
        error?: string;
      };
      if (data.ok && data.result && data.resultHash) {
        resolve({ result: data.result, resultHash: data.resultHash });
      } else {
        reject(new Error(data.error ?? "worker_failed"));
      }
    };
    worker.onerror = () => {
      window.clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      reject(new Error("worker_error"));
    };
    worker.postMessage({ payload: assignment.payload });
  });
}
