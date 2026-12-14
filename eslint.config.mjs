import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Deuda heredada (baseline 92d2d09: 127 `any`, 15 setState-en-effect).
    // Aviso en el código existente; error en los módulos nuevos (abajo).
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  {
    files: ["lib/auth/**", "lib/mcp/**", "lib/stats/**", "lib/antifragil/**", "tests/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "react-hooks/set-state-in-effect": "error",
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", ".agents/**", ".claude/**", "design-system/**"]),
]);
