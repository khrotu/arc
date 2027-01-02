import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
describe("arc extension package", () => {
  const root = path.resolve(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
  it("registers separate mono and pride view containers toggled by arc.isPrideMonth", () => {
    const containers = pkg.contributes.viewsContainers.activitybar as { id: string; when?: string }[];
    const mono = containers.find((c) => c.id === "arc-activitybar");
    const pride = containers.find((c) => c.id === "arc-activitybar-pride");
    expect(mono, "mono container").toBeDefined();
    expect(pride, "pride container").toBeDefined();
    expect(mono?.when, "mono when").toBe("!arc.isPrideMonth");
    expect(pride?.when, "pride when").toBe("arc.isPrideMonth");
    const monoViews = pkg.contributes.views["arc-activitybar"] as { id: string }[];
    const prideViews = pkg.contributes.views["arc-activitybar-pride"] as { id: string }[];
    expect(monoViews.find((v) => v.id === "arc-sidebar")).toBeDefined();
    expect(prideViews.find((v) => v.id === "arc-sidebar-pride")).toBeDefined();
  });
  it("all view ids across all containers are unique (VS Code requirement)", () => {
    const all: string[] = [];
    for (const vs of Object.values(pkg.contributes.views as Record<string, { id: string }[]>)) {
      for (const v of vs) all.push(v.id);
    }
    const dupes = all.filter((id, i) => all.indexOf(id) !== i);
    expect(dupes, `duplicate view ids: ${dupes.join(", ")}`).toEqual([]);
  });
  it("every command has a 'Arc' category and a title without an 'Arc:' prefix", () => {
    const cmds = pkg.contributes.commands as { command: string; title: string; category?: string }[];
    expect(cmds.length).toBeGreaterThan(0);
    for (const c of cmds) {
      expect(c.category, `command ${c.command} missing category`).toBe("Arc");
      expect(c.title, `command ${c.command} title should not start with 'Arc:'`).not.toMatch(/^Arc:/);
    }
  });
  it("uses only alphanumeric / _ / - in view container and view ids (VS Code rule)", () => {
    const ok = /^[A-Za-z0-9_-]+$/;
    const containers = pkg.contributes.viewsContainers.activitybar as { id: string }[];
    expect(containers.length, "at least one view container").toBeGreaterThan(0);
    for (const c of containers) {
      expect(c.id, `view container id "${c.id}" must match ${ok}`).toMatch(ok);
    }
    for (const [parent, views] of Object.entries(pkg.contributes.views as Record<string, { id: string }[]>)) {
      expect(parent, `view parent key "${parent}" must match ${ok}`).toMatch(ok);
      for (const v of views) {
        expect(v.id, `view id "${v.id}" must match ${ok}`).toMatch(ok);
      }
    }
  });
  it("ships the runtime bundle and excludes resources/ and sourcemaps from the package", () => {
    expect(pkg.main).toBe("dist/extension.js");
    const files = (pkg.files as string[]) ?? [];
    expect(files, "dist entry must be packaged").toContain("dist/**/*.js");
    expect(files, "package.json must be packaged").toContain("package.json");
    expect(files.filter((f) => f.includes("resources")), "package.json files must not include resources/").toEqual([]);
    expect(files.filter((f) => f.endsWith(".map")), "sourcemaps should not be packaged").toEqual([]);
  });
});