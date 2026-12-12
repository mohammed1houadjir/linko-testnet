import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

// إعداد ESLint الأساسي لمشروع Next.js
export default defineConfig([
  ...nextVitals,
  globalIgnores([".next/**", "node_modules/**", "next-env.d.ts"]),
]);
