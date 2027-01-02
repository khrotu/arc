import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { beforeAll, expect, it } from "vitest";
import type { HostMsg } from "@arc/host/protocol";
const webviewTest = it.skipIf(!existsSync(chromium.executablePath()));
const dir = fileURLToPath(new URL("../src/", import.meta.url));
let script: string;
beforeAll(async () => {
  const bundle = await build({
    absWorkingDir: dir,
    entryPoints: ["entry.tsx"],
    bundle: true,
    write: false,
    jsx: "automatic",
    alias: { "react": "preact/compat", "react-dom/client": "./react-dom-client.ts", "react/jsx-runtime": "preact/jsx-runtime" },
    loader: { ".svg": "text" },
  });
  script = bundle.outputFiles[0].text;
});
async function mount(browser: Browser, mode: "sidebar" | "fullscreen") {
  const viewport = mode === "sidebar" ? { width: 285, height: 550 } : { width: 900, height: 600 };
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  await page.route("**/*", (route) => route.abort());
  await page.setContent(`<div id="root" data-mode="${mode}"></div>`);
  await page.addStyleTag({ path: `${dir}styles.css` });
  await page.addScriptTag({ content: `
    const posted = [];
    function acquireVsCodeApi() {
      return { getState: () => ({}), setState() {}, postMessage: msg => posted.push(msg) };
    }
  ` });
  await page.addScriptTag({ content: script });
  await page.waitForFunction('posted.some(m => m.type === "ready")');
  const emit = (...events: HostMsg[]) => page.evaluate((messages) => {
    for (const data of messages) window.dispatchEvent(new MessageEvent("message", { data }));
  }, events);
  return { page, emit };
}
webviewTest("routes sidebar setup and authentication errors to the requested fullscreen tab", async () => {
  const browser = await chromium.launch();
  try {
    const { page, emit } = await mount(browser, "sidebar");
    await page.getByText("Set up a provider").click();
    await emit({ type: "provider/list", providers: [{ id: "local", kind: "openai-compatible", label: "Local", enabled: true, hasApiKey: false, apiKeyCount: 0 }] });
    await page.getByText("Add a model").click();
    await emit({ type: "error", code: "auth", message: "Invalid key", silent: true });
    await page.getByText("Provider settings").click();
    expect(await page.evaluate('posted.filter(m => m.type === "ui/openSettings").map(m => m.tab)')).toEqual(["providers", "models", "providers"]);
    await emit({ type: "ui/showSettings", tab: "providers" });
    expect(await page.getByRole("dialog", { name: "Settings" }).count()).toBe(0);
    const { page: main, emit: post } = await mount(browser, "fullscreen");
    await post({ type: "ui/showSettings", tab: "providers" });
    const active = main.locator('.arc-tab[aria-current="page"]');
    await active.getByText("Providers").waitFor();
    await main.keyboard.type("mode");
    expect(await main.getByLabel("Search settings").inputValue()).toBe("mode");
    await post({ type: "ui/showSettings", tab: "models" });
    await active.getByText("Models").waitFor();
    expect(await main.getByLabel("Search settings").inputValue()).toBe("");
    await main.getByText("Workspace", { exact: true }).click();
    await post({ type: "ui/showSettings", tab: "models" });
    await active.getByText("Models").waitFor();
    await main.keyboard.press("Escape");
    await main.getByRole("dialog").waitFor({ state: "hidden" });
    await main.getByTitle("Settings", { exact: true }).click();
    await active.getByText("Models").waitFor();
  } finally {
    await browser.close();
  }
}, 15000);
webviewTest("keeps model and mode names available without showing labels in the composer", async () => {
  const browser = await chromium.launch();
  try {
    const { page, emit } = await mount(browser, "fullscreen");
    await emit({ type: "session/init", sessionId: "chat", models: [{ id: "small", label: "Small", tier: "low", contextWindow: 10000, providers: [], costPer1mIn: 0, costPer1mOut: 0 }], currentModelId: "small", modes: [{ slug: "code", description: "Code" }], currentMode: "code" });
    const model = page.getByRole("button", { name: "Small | low" });
    expect(await model.innerText()).toBe("");
    expect(await page.getByRole("button", { name: "Code mode" }).innerText()).toBe("");
    await model.click();
    await page.getByLabel("Search models").press("Enter");
    expect(await page.evaluate('posted.find(m => m.type === "model/select")')).toEqual({ type: "model/select", modelId: "small" });
  } finally {
    await browser.close();
  }
}, 15000);
webviewTest("keeps the active step and a pending decision distinct in the sidebar", async () => {
  const browser = await chromium.launch();
  try {
    const { page, emit } = await mount(browser, "sidebar");
    await emit(
      { type: "model/list", models: [{ id: "small", label: "Small", tier: "low", contextWindow: 10000, providers: [], costPer1mIn: 0, costPer1mOut: 0 }], currentModelId: "small" },
      { type: "session/replaceState", messages: [{ id: "u", role: "user", content: "Check search", ts: 1 }], steps: [] },
      { type: "context/stats", cost: 0.037, tokens: 100, usedPct: 1, window: 10000 },
    );
    await page.getByText("Check search").waitFor();
    expect(await page.locator(".arc-onboarding").count()).toBe(0);
    expect(await page.locator(".arc-topbar-cost").innerText()).toBe("$0.037");
    const command = `pnpm test ${"test/search.test.ts ".repeat(16)}--coverage`;
    const step = { id: "run", type: "tool", title: "Running tests", toolName: "shell.run", command, pending: true, ts: 3 } as const;
    await emit(
      { type: "session/turnStart", turnId: "t" },
      { type: "session/steps", steps: [
        { id: "change", type: "handoff", fromModel: "Small", toModel: "Big", title: "Handoff", reason: "Check focus", ts: 2 },
        step,
      ] },
      { type: "todo/update", items: [{ id: "test", state: "in_progress", text: "Test search" }] },
    );
    const row = page.getByRole("button", { name: "Running tests" });
    await row.waitFor();
    expect(await page.locator(".arc-working").count()).toBe(0);
    await row.click();
    await emit({ type: "session/stepUpdate", step: { ...step, output: "Starting" } });
    await page.getByRole("button", { name: "Model handoff: Small to Big" }).click();
    await page.getByText("Check focus").waitFor();
    expect(await row.getAttribute("aria-expanded")).toBe("false");
    await page.locator(".arc-composer-plan-head").click();
    const editor = page.getByRole("textbox");
    await editor.fill("Check the keyboard too");
    await emit({ type: "approval/request", id: "a", kind: "shell", command, description: "Run shell.run?\n\npnpm..." });
    await page.getByText(command, { exact: true }).waitFor();
    const hint = page.getByText("Scroll for more");
    await hint.waitFor();
    await page.locator(".arc-composer-approval-body").press("End");
    await hint.waitFor({ state: "hidden" });
    expect(await page.locator("pre[data-arc-err]").count()).toBe(0);
    expect(await page.locator(".arc-composer-plan-head").getAttribute("aria-expanded")).toBe("false");
    const deny = page.getByRole("button", { name: /Deny/ });
    await deny.press("Enter");
    await deny.waitFor({ state: "hidden" });
    expect(await page.evaluate('posted.filter(m => m.type === "approval/response")')).toEqual([{ type: "approval/response", id: "a", allowed: false }]);
    expect(await page.locator(".arc-composer-plan-head").getAttribute("aria-expanded")).toBe("true");
    expect(await editor.innerText()).toBe("Check the keyboard too");
    await editor.press("Control+Enter");
    expect(await page.evaluate('posted.find(m => m.type === "chat/guidance")')).toEqual({ type: "chat/guidance", text: "Check the keyboard too" });
    await editor.fill("Run the rest");
    await editor.press("Enter");
    expect(await page.evaluate('posted.find(m => m.type === "chat/queue")')).toMatchObject({ text: "Run the rest" });
    await emit({ type: "session/queue", queued: { id: "1", mode: "queued", text: "Run the rest" } });
    await page.locator(".arc-composer-queue").waitFor();
    expect(await page.evaluate('posted.some(m => m.type === "chat/send")')).toBe(false);
    const { page: main, emit: post } = await mount(browser, "fullscreen");
    await post({ type: "session/init", sessionId: "chat", chatId: "chat", models: [], currentModelId: "" });
    await post({ type: "session/replaceState", sessionId: "chat", steps: [], messages: [], live: {
      turnId: "t", partial: { id: "text", text: "So far", ts: 2 }, approvals: [], draft: { text: "Unsaved" },
    } });
    await main.getByText("So far").waitFor();
    await main.getByTitle("Stop", { exact: true }).waitFor();
    expect(await main.getByRole("textbox").innerText()).toBe("Unsaved");
    await post({ type: "session/draft", sessionId: "chat", patch: { text: "Updated" } });
    await post({ type: "session/assistantText", sessionId: "chat", id: "text", text: "So far so good" });
    await main.getByText("So far so good").waitFor();
    await post({ type: "session/turnEnd", sessionId: "old", turnId: "t", ok: true });
    expect(await main.getByTitle("Stop", { exact: true }).count()).toBe(1);
    await post({ type: "session/message", sessionId: "chat", message: { id: "text", role: "assistant", content: "So far so good", ts: 2 } });
    await post({ type: "session/turnEnd", sessionId: "chat", turnId: "t", ok: true });
    await main.getByTitle("Stop", { exact: true }).waitFor({ state: "hidden" });
    expect(await main.getByText("So far so good").count()).toBe(1);
    expect(await main.getByRole("textbox").innerText()).toBe("Updated");
    await main.close();
    await emit({ type: "session/turnEnd", turnId: "t", ok: true });
    await emit({ type: "session/queue" });
    await page.locator(".arc-composer-queue").waitFor({ state: "hidden" });
    expect(await page.evaluate('posted.some(m => m.type === "chat/send")')).toBe(false);
  } finally {
    await browser.close();
  }
}, 15000);