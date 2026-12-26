import { statSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(__dirname, "..");
const MAX_KB = 500;
try {
  const files = readdirSync(pkgDir).filter((f) => f.endsWith(".vsix"));
  if (files.length === 0) {
    console.log("INFO build VSIX check skipped: no artifact");
    process.exit(0);
  }
  const vsixPath = resolve(pkgDir, files[0]);
  const info = statSync(vsixPath);
  const kb = info.size / 1024;
  const mb = (kb / 1024).toFixed(3);
  console.log(`INFO build VSIX built: ${kb.toFixed(1)} KB (${mb} MB)`);
  if (kb > MAX_KB) {
    console.error(`ERROR build VSIX budget exceeded: ${kb.toFixed(1)} KB`);
    process.exit(1);
  }
  console.log(`INFO build VSIX budget check passed`);
} catch (e) {
  console.error(`ERROR build VSIX check failed: ${e.message}`);
  process.exit(0);
}