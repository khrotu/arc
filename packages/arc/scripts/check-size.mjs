import { statSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createCliLogger } from "./cli-log.mjs";
const LOG = createCliLogger("build.check-size");
const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(__dirname, "..");
const MAX_KB = 500;
try {
  const files = readdirSync(pkgDir).filter((f) => f.endsWith(".vsix"));
  if (files.length === 0) {
    LOG.debug("VSIX check skipped: no artifact");
    process.exit(0);
  }
  const vsixPath = resolve(pkgDir, files[0]);
  const info = statSync(vsixPath);
  const kb = info.size / 1024;
  const mb = (kb / 1024).toFixed(3);
  LOG.info("VSIX built: %s KB (%s MB)", kb.toFixed(1), mb);
  if (kb > MAX_KB) {
    LOG.error("VSIX budget exceeded: %s KB", kb.toFixed(1));
    process.exit(1);
  }
  LOG.info("VSIX budget check passed");
} catch (e) {
  LOG.error("VSIX check failed: %s", e.message);
  process.exit(1);
}
