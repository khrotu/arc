import tsParser from "@typescript-eslint/parser";
import tseslint from "@typescript-eslint/eslint-plugin";
import stylistic from "@stylistic/eslint-plugin";
export default [
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/out/**", "**/coverage/**"],
  },
  {
    files: ["packages/**/*.js", "packages/**/*.mjs", "packages/**/*.cjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: { indent: ["error", 2] },
  },
  {
    files: ["packages/**/*.ts", "packages/**/*.tsx"],
    languageOptions: { parser: tsParser },
    plugins: { "@stylistic": stylistic, "@typescript-eslint": tseslint },
    rules: {
      indent: "off",
      "@stylistic/indent": ["error", 2],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": "error",
      "no-console": "error",
    },
  },
];
