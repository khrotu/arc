import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockOpenAiServer } from "./mock-openai.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_ROOT = path.resolve(HERE, "..");
const CLI = path.join(HARNESS_ROOT, "bin", "arc-harness.mjs");

let failed = 0;
function check(name, fn) {
  try {
    const detail = fn();
    process.stdout.write(`PASS  harness/${name}${detail ? ` - ${detail}` : ""}\n`);
  } catch (error) {
    failed++;
    process.stdout.write(`FAIL  harness/${name} - ${error.message}\n`);
  }
}
function must(value, message) {
  if (!value) throw new Error(message);
}
function runCli(args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: options.cwd ?? HARNESS_ROOT,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, options.timeoutMs ?? 60_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}
function parseJsonl(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    events.push(JSON.parse(line));
  }
  return events;
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arc-harness-selftest-"));
const servers = [];
try {
  {
    const r = await runCli(["doctor", "--json"], { env: { ARC_HARNESS_PROFILE: path.join(tempRoot, "doctor-profile") } });
    check("doctor", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 200)}`);
      const j = JSON.parse(r.stdout);
      must(j.extensionBundle && fs.existsSync(j.extensionBundle), "extension bundle missing");
      must(j.harnessVersion === "0.1.0", `harness version ${j.harnessVersion}`);
      return `Arc ${j.arcVersion}`;
    });
  }

  {
    const server = await startMockOpenAiServer();
    servers.push(server);
    const profile = path.join(tempRoot, "basic-profile");
    const workspace = path.join(tempRoot, "basic-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--input-price", "1",
      "--output-price", "2",
      "--auto-approve", "all",
      "--json",
      "Say hello.",
    ]);
    check("run basic", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 300)}`);
      const events = parseJsonl(r.stdout);
      const result = events.find((event) => event.type === "result");
      must(result && result.ok === true, "missing ok result");
      must(result.text.includes("Hello from mock Arc"), `text ${result.text}`);
      must(result.costUsd > 0, "cost not recorded");
      must(server.requests.length === 1, `requests ${server.requests.length}`);
      const sys = server.requests[0].messages.find((message) => message.role === "system")?.content ?? "";
      must(sys.includes("You are Arc, an agentic coding assistant"), "Arc system prompt missing");
      const toolNames = (server.requests[0].tools ?? []).map((tool) => tool.function?.name);
      must(toolNames.includes("fileread") && toolNames.includes("shellrun"), "Arc tools missing");
      return "Arc prompt, tools, usage";
    });
  }

  {
    const server = await startMockOpenAiServer({
      script: ({ toolMessages }) => toolMessages > 0
        ? { text: "Updated the file.", usage: { prompt_tokens: 10, completion_tokens: 4 } }
        : {
            text: "Writing the file.",
            toolCall: { id: "call_write_1", name: "filewrite", args: { path: "note.txt", content: "updated by arc\n" } },
            usage: { prompt_tokens: 15, completion_tokens: 6 },
          },
    });
    servers.push(server);
    const profile = path.join(tempRoot, "tool-profile");
    const workspace = path.join(tempRoot, "tool-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, "note.txt"), "initial\n");
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--input-price", "1",
      "--output-price", "2",
      "--auto-approve", "all",
      "--max-steps", "10",
      "--json",
      "Update note.txt",
    ]);
    check("run tool call", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 300)}`);
      const events = parseJsonl(r.stdout);
      const tool = events.find((event) => event.type === "tool_call" && event.toolName === "file.write");
      must(tool && tool.ok === true, "file.write tool_call missing");
      must(events.filter((event) => event.type === "model_call").length === 2, "model call count");
      must(fs.readFileSync(path.join(workspace, "note.txt"), "utf8") === "updated by arc\n", "file not written");
      return "file.write + multi-round";
    });
  }

  {
    const server = await startMockOpenAiServer();
    servers.push(server);
    const profile = path.join(tempRoot, "human-profile");
    const workspace = path.join(tempRoot, "human-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--auto-approve", "all",
      "Say hello.",
    ]);
    check("run human output", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 300)}`);
      must(r.stdout.includes("Hello from mock Arc."), `stdout ${r.stdout}`);
      return "streamed text";
    });
  }

  {
    const server = await startMockOpenAiServer({
      script: ({ toolMessages }) => toolMessages > 0
        ? { text: "Handled denial.", usage: { prompt_tokens: 10, completion_tokens: 2 } }
        : {
            text: "Trying a write.",
            toolCall: { id: "call_approval_1", name: "filewrite", args: { path: "blocked.txt", content: "blocked" } },
            usage: { prompt_tokens: 12, completion_tokens: 3 },
          },
    });
    servers.push(server);
    const profile = path.join(tempRoot, "approval-profile");
    const workspace = path.join(tempRoot, "approval-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--auto-approve", "off",
      "--json",
      "Write blocked.txt",
    ]);
    check("run approval denial", () => {
      const events = parseJsonl(r.stdout);
      const approval = events.find((event) => event.type === "approval");
      must(approval && approval.allowed === false, "approval not denied");
      const tool = events.find((event) => event.type === "tool_call");
      must(tool && tool.ok === false, "denied tool not marked failed");
      must(!fs.existsSync(path.join(workspace, "blocked.txt")), "denied write happened");
      return "approval denied, tool blocked";
    });
  }

  {
    const server = await startMockOpenAiServer({
      script: () => ({ text: "expensive", usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } }),
    });
    servers.push(server);
    const profile = path.join(tempRoot, "cost-profile");
    const workspace = path.join(tempRoot, "cost-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--input-price", "1",
      "--output-price", "2",
      "--max-cost", "0.5",
      "--auto-approve", "all",
      "--json",
      "Spend too much",
    ]);
    check("run cost limit", () => {
      must(r.status === 1, `exit ${r.status}`);
      const events = parseJsonl(r.stdout);
      must(events.some((event) => event.type === "cost_limit"), "cost_limit missing");
      const result = events.find((event) => event.type === "result");
      must(result && result.ok === false && result.costLimited === true, "result not cost limited");
      must(events.some((event) => event.type === "turn_end"), "turn did not stop");
      return "stopped at cost limit";
    });
  }

  {
    const server = await startMockOpenAiServer();
    servers.push(server);
    const profile = path.join(tempRoot, "opencode-profile");
    const workspace = path.join(tempRoot, "opencode-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "opencode-go",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--disable-tools", "web.fetch,web.search,clarification.askUser,subagent.spawn,handoff,shell.run,shell.backgroundRun,shell.check,shell.write,shell.kill",
      "--auto-approve", "all",
      "--json",
      "hello",
    ], { env: { OPENCODE_GO_API_KEY: "env-key" } });
    check("run opencode-go policy", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 200)}`);
      const request = server.requests[0];
      must(request, "no provider request");
      const names = (request.tools ?? []).map((tool) => tool.function?.name);
      for (const blocked of ["webfetch", "websearch", "clarificationaskUser", "subagentspawn", "handoff", "shellrun", "shellbackgroundRun"]) {
        must(!names.includes(blocked), `tool still offered: ${blocked}`);
      }
      must(names.includes("fileread") && names.includes("filewrite"), "file tools missing");
      const secrets = JSON.parse(fs.readFileSync(path.join(profile, "globalStorage", "secrets.json"), "utf8"));
      must(secrets["arc.apiKey.opencode-go"] === "env-key", "env API key not stored");
      const result = parseJsonl(r.stdout).find((event) => event.type === "result");
      must(result?.providerId === "opencode-go", "provider mismatch");
      return "env key, restricted tools";
    });
  }

  {
    const server = await startMockOpenAiServer();
    servers.push(server);
    const profile = path.join(tempRoot, "chat-profile");
    const workspace = path.join(tempRoot, "chat-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const r = await runCli([
      "chat",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "mock-model",
      "--base-url", server.baseUrl,
      "--api-key", "test-key",
      "--auto-approve", "all",
      "--json",
    ], { stdin: "hello\n/exit\n" });
    check("chat session", () => {
      must(r.status === 0, `exit ${r.status}: ${r.stderr.slice(0, 200)}`);
      const events = parseJsonl(r.stdout);
      must(events.some((event) => event.type === "session"), "session missing");
      const result = events.find((event) => event.type === "result");
      must(result && result.text.includes("Hello from mock Arc"), "chat response missing");
      return "one prompt, clean exit";
    });
  }

  {
    const server = await startMockOpenAiServer();
    servers.push(server);
    const profile = path.join(tempRoot, "models-profile");
    const workspace = path.join(tempRoot, "models-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    await runCli([
      "run",
      "--workspace", workspace,
      "--profile", profile,
      "--provider", "openai",
      "--provider-kind", "openai",
      "--model", "configured-model",
      "--base-url", server.baseUrl,
      "--api-key", "k",
      "--auto-approve", "all",
      "--json",
      "hello",
    ]);
    const models = await runCli(["models", "--profile", profile, "--json"]);
    check("models command", () => {
      must(models.status === 0, `exit ${models.status}: ${models.stderr.slice(0, 200)}`);
      const j = JSON.parse(models.stdout);
      must(j.currentModelId === "configured-model", "model not configured");
      must(j.models.length === 1 && j.providers.length === 1, "registry shape");
      return "registry persisted";
    });
  }
} finally {
  for (const server of servers) {
    try {
      await server.close();
    } catch {}
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
