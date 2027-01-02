import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { formatDepGraph, generateDependencyGraph } from "../../src/util/dep-graph";
import { createTempDirs } from "./helpers";
const temp = createTempDirs();
afterEach(async () => {
  await temp.cleanup();
});
describe("dependency graph", () => {
  it("resolves relative imports across extensions, re-exports, and bare specifiers", async () => {
    const root = await temp.dir("arc-dep-");
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), 'import { b } from "./b";\nexport * from "./c.js";\n');
    await fs.writeFile(path.join(root, "src", "b.ts"), 'import "./a";\n');
    await fs.writeFile(path.join(root, "src", "c.ts"), "export const c = 1;\n");
    await fs.writeFile(path.join(root, "src", "d.ts"), 'import { missing } from "./nope";\nimport "node:fs";\n');
    const nodes = await generateDependencyGraph(root);
    const byFile = new Map(nodes.map((n) => [n.file.replace(/\\/g, "/"), n]));
    expect(byFile.get("src/a.ts")?.imports).toEqual(expect.arrayContaining(["src/b.ts", "src/c.ts"]));
    expect(byFile.get("src/b.ts")?.imports).toContain("src/a.ts");
    expect(byFile.get("src/a.ts")?.importedBy).toContain("src/b.ts");
    expect(byFile.get("src/d.ts")?.imports).toEqual([]);
  });
  it("reports only real cycles when another file imports into a cycle", async () => {
    const root = await temp.dir("arc-p2-dep-");
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), 'import { b } from "./b";\nexport const a = b;\n');
    await fs.writeFile(path.join(root, "src", "b.ts"), 'import { a } from "./a";\nexport const b = a;\n');
    await fs.writeFile(path.join(root, "src", "c.ts"), 'import { a } from "./a";\nexport const c = a;\n');
    const nodes = await generateDependencyGraph(root);
    const graph = formatDepGraph(nodes, root);
    const cycles = graph.split("### Circular dependencies")[1]?.split("### Full dependency table")[0] ?? "";
    expect(cycles).toContain("src/a.ts -> src/b.ts -> src/a.ts");
    expect(cycles).not.toContain("c.ts");
  });
});