import { describe, it, expect, afterEach, vi } from "vitest";
import { createBrowser } from "../src/browser/browser";
interface MockRoute {
  request(): { url(): string };
  abort(): Promise<void>;
  fulfill(opts: Record<string, unknown>): Promise<void>;
  continue(): Promise<void>;
}
type RouteHandler = (route: MockRoute) => unknown;
interface MockPage {
  handlers: Record<string, ((...args: unknown[]) => void)[]>;
  on(event: string, fn: (...args: unknown[]) => void): void;
  url(): string;
  goto(url: string): Promise<void>;
  close(): Promise<void>;
  content(): Promise<string>;
  evaluate(script: string): Promise<unknown>;
  click(...args: unknown[]): Promise<void>;
  fill(...args: unknown[]): Promise<void>;
  hover(): Promise<void>;
  dragAndDrop(): Promise<void>;
  waitForSelector(): Promise<void>;
  waitForURL(): Promise<void>;
  waitForLoadState(): Promise<void>;
  screenshot(): Promise<void>;
  accessibility: { snapshot(): Promise<null> };
}
interface MockState {
  routeHandlers: Map<string, RouteHandler>;
  routeCalls: number;
  unrouteCalls: number;
  pageCloseCalls: number;
  failGoto: boolean;
  pages: MockPage[];
  gotoCalls: string[];
  clicks: unknown[][];
  fills: unknown[][];
}
const playwrightMock = vi.hoisted(() => {
  const state: MockState = {
    routeHandlers: new Map(),
    routeCalls: 0,
    unrouteCalls: 0,
    pageCloseCalls: 0,
    failGoto: false,
    pages: [],
    gotoCalls: [],
    clicks: [],
    fills: [],
  };
  const makePage = (): MockPage => {
    const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
    let currentUrl = "about:blank";
    const page: MockPage = {
      handlers,
      on(event, fn) { (handlers[event] ??= []).push(fn); },
      url() { return currentUrl; },
      async goto(url) {
        if (state.failGoto) throw new Error("goto failed");
        state.gotoCalls.push(url);
        currentUrl = url;
      },
      async close() { state.pageCloseCalls++; },
      async content() { return "<html></html>"; },
      async evaluate() { return "ok"; },
      async click(...args) { state.clicks.push(args); },
      async fill(...args) { state.fills.push(args); },
      async hover() {},
      async dragAndDrop() {},
      async waitForSelector() {},
      async waitForURL() {},
      async waitForLoadState() {},
      async screenshot() {},
      accessibility: { async snapshot() { return null; } },
    };
    state.pages.push(page);
    return page;
  };
  const context = {
    async newPage() { return makePage(); },
    async route(pattern: string, handler: RouteHandler) {
      state.routeCalls++;
      state.routeHandlers.set(pattern, handler);
    },
    async unroute(pattern: string) {
      state.unrouteCalls++;
      state.routeHandlers.delete(pattern);
    },
  };
  const browser = {
    async newContext() { return context; },
    async close() {},
  };
  const launcher = { async launch() { return browser; } };
  return { state, module: { chromium: launcher, firefox: launcher } };
});
vi.mock("playwright", () => playwrightMock.module);
function mockRoute(): MockRoute & {
  abort: ReturnType<typeof vi.fn<() => Promise<void>>>;
  fulfill: ReturnType<typeof vi.fn<(opts: Record<string, unknown>) => Promise<void>>>;
  continue: ReturnType<typeof vi.fn<() => Promise<void>>>;
} {
  return {
    request: () => ({ url: () => "https://example.test/a" }),
    abort: vi.fn(async () => {}),
    fulfill: vi.fn(async () => {}),
    continue: vi.fn(async () => {}),
  };
}
afterEach(() => {
  const state = playwrightMock.state;
  state.routeHandlers.clear();
  state.routeCalls = 0;
  state.unrouteCalls = 0;
  state.pageCloseCalls = 0;
  state.failGoto = false;
  state.pages.length = 0;
  state.gotoCalls.length = 0;
  state.clicks.length = 0;
  state.fills.length = 0;
});
describe("browser adapter", () => {
  it("allows http(s) navigation, enforces URL protocol guards, and manages tabs", async () => {
    const browser = await createBrowser("chromium", true);
    const badData = await browser.navigate("data:text/html,<h1>blocked</h1>");
    expect(badData.ok).toBe(false);
    expect(badData.output).toContain("Refusing");
    expect((await browser.navigate("javascript:alert(1)")).ok).toBe(false);
    expect((await browser.navigate("not a url")).ok).toBe(false);
    expect(playwrightMock.state.gotoCalls).toEqual([]);
    const nav = await browser.navigate("https://example.test/one");
    expect(nav.ok).toBe(true);
    expect(playwrightMock.state.gotoCalls).toEqual(["https://example.test/one"]);
    const opened = await browser.newTab("https://example.test/two");
    expect(opened.ok).toBe(true);
    expect(opened.tabId).toBeDefined();
    const tabs = await browser.listTabs();
    expect(tabs.tabs?.map((t) => [t.url, t.active])).toEqual([
      ["https://example.test/one", false],
      ["https://example.test/two", true],
    ]);
    const firstId = tabs.tabs?.[0].id as string;
    expect((await browser.switchTab(firstId)).ok).toBe(true);
    expect((await browser.listTabs()).tabs?.find((t) => t.id === firstId)?.active).toBe(true);
    expect((await browser.switchTab("missing")).ok).toBe(false);
    expect((await browser.navigate("https://example.test/three", "missing")).ok).toBe(false);
    expect((await browser.newTab("data:text/html,bad")).ok).toBe(false);
    expect((await browser.listTabs()).tabs).toHaveLength(2);
    expect((await browser.closeTab(opened.tabId as string)).ok).toBe(true);
    expect((await browser.listTabs()).tabs).toHaveLength(1);
    expect((await browser.closeTab("missing")).ok).toBe(false);
    await browser.close();
  });
  it("deduplicates intercept handlers, updates rules, and cleans up failed tabs", async () => {
    const browser = await createBrowser("chromium", true);
    expect((await browser.intercept("**/a*", { block: true })).ok).toBe(true);
    expect((await browser.intercept("**/a*", { status: 201, body: "mocked", contentType: "text/plain" })).ok).toBe(true);
    expect(playwrightMock.state.routeCalls).toBe(1);
    const handler = playwrightMock.state.routeHandlers.get("**/a*");
    expect(handler).toBeDefined();
    const fulfilled = mockRoute();
    await handler?.(fulfilled);
    expect(fulfilled.fulfill).toHaveBeenCalledWith({ status: 201, contentType: "text/plain", body: "mocked" });
    expect(fulfilled.abort).not.toHaveBeenCalled();
    expect((await browser.intercept("**/a*", { block: true })).ok).toBe(true);
    const blocked = mockRoute();
    await handler?.(blocked);
    expect(blocked.abort).toHaveBeenCalledTimes(1);
    expect(blocked.fulfill).not.toHaveBeenCalled();
    expect((await browser.unintercept("**/a*")).ok).toBe(true);
    expect(playwrightMock.state.unrouteCalls).toBe(1);
    expect(playwrightMock.state.routeHandlers.has("**/a*")).toBe(false);
    expect((await browser.unintercept("**/a*")).ok).toBe(false);
    const continued = mockRoute();
    await handler?.(continued);
    expect(continued.continue).toHaveBeenCalledTimes(1);
    expect((await browser.intercept("**/a*", { block: true })).ok).toBe(true);
    expect(playwrightMock.state.routeCalls).toBe(2);
    playwrightMock.state.failGoto = true;
    const failed = await browser.newTab("https://example.test/fail");
    expect(failed.ok).toBe(false);
    expect((await browser.listTabs()).tabs).toHaveLength(1);
    expect(playwrightMock.state.pageCloseCalls).toBe(1);
    await browser.close();
  });
  it("sandboxes browser.runCode to queued page operations", async () => {
    const browser = await createBrowser("chromium", true);
    const escape1 = await browser.runCode('return []["con"+"structor"]["con"+"structor"]("return pro"+"cess")();');
    expect(escape1.ok).toBe(false);
    expect(escape1.output).toMatch(/Playwright code failed/);
    const escape2 = await browser.runCode('return ({})["con"+"structor"]["con"+"structor"]("return glo"+"balThis")();');
    expect(escape2.ok).toBe(false);
    const proto = await browser.runCode('({}).__proto__["polluted"] = true;');
    expect(proto.ok).toBe(false);
    const tamper = await browser.runCode('globalThis.__state[0] = { method: "click", argsJson: "[]" };');
    expect(tamper.ok).toBe(false);
    const protoPollute = await browser.runCode('({})["__pro"+"to__"]["arcPolluted"] = true; page.click("ok");');
    expect(protoPollute.ok).toBe(true);
    expect(({} as Record<string, unknown>).arcPolluted).toBeUndefined();
    expect(playwrightMock.state.clicks).toEqual([["ok", { timeout: 5_000 }]]);
    const res = await browser.runCode('page.click("a"); page.fill("s", { toString() { return "typed"; } }); return 123;');
    expect(res.ok).toBe(true);
    expect(playwrightMock.state.clicks).toContainEqual(["a", { timeout: 5_000 }]);
    expect(playwrightMock.state.fills).toEqual([["s", "typed", { timeout: 5_000 }]]);
    const evaluate = await browser.runCode('page.evaluate("1 + 1");');
    expect(evaluate.ok).toBe(false);
    expect(evaluate.output).toContain("page.evaluate is not allowed");
    const capped = await browser.runCode('for (let i = 0; i < 120; i++) page.click("x");');
    expect(capped.ok).toBe(false);
    expect(capped.output).toContain("Too many browser operations queued");
    await browser.close();
  });
  it("bounds microtask escapes inside browser.runCode", async () => {
    const browser = await createBrowser("chromium", true);
    const escaped = await browser.runCode('Promise.resolve().then(() => { while (true) {} }); page.click("x");');
    expect(escaped.ok).toBe(false);
    expect(escaped.output).toMatch(/timed out/i);
    playwrightMock.state.clicks.length = 0;
    const normal = await browser.runCode('Promise.resolve().then(() => page.click("later")); page.click("now");');
    expect(normal.ok).toBe(true);
    expect(playwrightMock.state.clicks.map((c) => c[0])).toEqual(["now"]);
    await browser.close();
  }, 10_000);
  it("applies queued dialog decisions to the next dialog", async () => {
    const browser = await createBrowser("chromium", true);
    const handler = playwrightMock.state.pages[0]?.handlers["dialog"]?.[0];
    expect(handler).toBeDefined();
    const accept = vi.fn();
    const dismiss = vi.fn();
    await browser.dialog(true, "hello");
    handler?.({ accept, dismiss });
    expect(accept).toHaveBeenCalledWith("hello");
    expect(dismiss).not.toHaveBeenCalled();
    await browser.dialog(false);
    handler?.({ accept, dismiss });
    expect(dismiss).toHaveBeenCalledTimes(1);
    await browser.close();
  });
});