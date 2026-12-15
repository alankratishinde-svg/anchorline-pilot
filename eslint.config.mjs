import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Server components render per request; reading the clock there is intended.
  { files: ["src/app/**/*.tsx", "src/components/*.tsx"], rules: { "react-hooks/purity": "off", "react/no-unescaped-entities": "off" } },
  { ignores: ["src/lib/migrations.generated.ts"] },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
