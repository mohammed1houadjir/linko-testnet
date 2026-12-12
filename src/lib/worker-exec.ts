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
    } else if (payload.kind === "image_resize") {
      const blob = await (await fetch(payload.imageDataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const targetWidth = payload.targetWidth;
      const targetHeight = Math.max(1, Math.round(bitmap.height * targetWidth / bitmap.width));
      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
      const pixels = ctx.getImageData(0, 0, targetWidth, targetHeight).data;
      result = {
        width: targetWidth,
        height: targetHeight,
        pixelSha256: await sha256Bytes(pixels),
      };
    } else {
      throw new Error("unsupported_task");
    }
    const canonical = JSON.stringify(result);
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
