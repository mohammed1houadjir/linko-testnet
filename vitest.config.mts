import { defineConfig } from "vitest/config";
import path from "node:path";

// إعداد اختبارات الوحدات مع اختصار مسار src
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
