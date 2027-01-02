import * as http from "node:http";
import type { AddressInfo } from "node:net";
export interface FakeMcpServerOptions {
  onInitialize?: () => void;
  sendEndpointAfterInit?: boolean;
  endpoint?: string | ((port: number) => string);
  capabilities?: Record<string, unknown>;
}
export interface FakeMcpServer {
  url: string;
  close: () => Promise<void>;
  push: (event: string, data: string) => void;
  closeStream: () => void;
  toolList: { name: string; description?: string; inputSchema?: Record<string, unknown> }[];
  resourceList: { uri: string; name?: string; description?: string; mimeType?: string }[];
  promptList: { name: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] }[];
  callLog: { name: string; args: Record<string, unknown> }[];
  readResourceLog: string[];
  getPromptLog: { name: string; args?: Record<string, unknown> }[];
  responseLog: { id: number | string; result?: unknown; error?: { code: number; message: string } }[];
  requestLog: string[];
  initializeCount: number;
  failTools: boolean;
  unsupportedResources: boolean;
  unsupportedPrompts: boolean;
  pending: Map<string, http.ServerResponse>;
}
export function startFakeMcp(opts: FakeMcpServerOptions = {}): Promise<FakeMcpServer> {
  const state: FakeMcpServer = {
    url: "",
    close: async () => {},
    push: () => {},
    closeStream: () => {},
    toolList: [{ name: "echo", description: "Echoes input", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
    resourceList: [{ uri: "file://hello.txt", name: "hello", mimeType: "text/plain" }],
    promptList: [{ name: "greet", description: "Greet someone", arguments: [{ name: "who", required: true }] }],
    callLog: [],
    readResourceLog: [],
    getPromptLog: [],
    responseLog: [],
    requestLog: [],
    initializeCount: 0,
    failTools: false,
    unsupportedResources: false,
    unsupportedPrompts: false,
    pending: new Map(),
  };
  const streams = new Set<http.ServerResponse>();
  const sockets = new Set<import("node:net").Socket>();
  const pushToStreams = (event: string, data: string): void => {
    for (const res of streams) res.write(`event: ${event}\ndata: ${data}\n\n`);
  };
  state.push = pushToStreams;
  state.closeStream = () => {
    for (const res of streams) res.end();
    streams.clear();
  };
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        if (req.method === "GET" && req.headers.accept?.includes("text/event-stream")) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
          streams.add(res);
          req.on("close", () => {
            streams.delete(res);
            state.pending.clear();
          });
          if (opts.sendEndpointAfterInit !== false) {
            const port = (server.address() as AddressInfo).port;
            const endpoint = typeof opts.endpoint === "function"
              ? opts.endpoint(port)
              : opts.endpoint ?? `http://127.0.0.1:${port}/msg`;
            res.write(`event: endpoint\ndata: ${endpoint}\n\n`);
          }
          return;
        }
        if (req.method === "POST") {
          let body = "";
          req.on("data", (c: Buffer) => { body += c.toString(); });
          req.on("end", () => {
            const j = JSON.parse(body) as {
              id?: number | string;
              method?: string;
              params?: { name?: string; arguments?: Record<string, unknown>; uri?: string };
              result?: unknown;
              error?: { code: number; message: string };
            };
            if (!j.method) {
              state.responseLog.push({ id: j.id ?? "", result: j.result, error: j.error });
              res.writeHead(202).end();
              return;
            }
            state.requestLog.push(j.method);
            if (j.method === "notifications/initialized") {
              res.writeHead(202).end();
              return;
            }
            if (j.method === "tools/list" && state.failTools) {
              res.writeHead(500, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: "tools unavailable" }));
              return;
            }
            if (j.method === "resources/list" && state.unsupportedResources) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, error: { code: -32601, message: "Method not found" } }));
              return;
            }
            if (j.method === "prompts/list" && state.unsupportedPrompts) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, error: { code: -32601, message: "Method not found" } }));
              return;
            }
            let result: unknown = {};
            if (j.method === "initialize") {
              state.initializeCount++;
              result = {
                protocolVersion: "2024-11-05",
                capabilities: opts.capabilities ?? { tools: {}, resources: {}, prompts: {} },
                serverInfo: { name: "fake", version: "0.0.1" },
              };
              opts.onInitialize?.();
            } else if (j.method === "tools/list") {
              result = { tools: state.toolList };
            } else if (j.method === "resources/list") {
              result = { resources: state.resourceList };
            } else if (j.method === "prompts/list") {
              result = { prompts: state.promptList };
            } else if (j.method === "tools/call") {
              const args = j.params?.arguments ?? {};
              state.callLog.push({ name: j.params?.name ?? "", args });
              result = { content: [{ type: "text", text: `called ${j.params?.name} with ${JSON.stringify(args)}` }] };
            } else if (j.method === "resources/read") {
              state.readResourceLog.push(j.params?.uri ?? "");
              result = { contents: [{ uri: j.params?.uri, text: `content of ${j.params?.uri}` }] };
            } else if (j.method === "prompts/get") {
              state.getPromptLog.push({ name: j.params?.name ?? "", args: j.params?.arguments });
              result = { messages: [{ role: "user", content: { type: "text", text: `Hello, ${j.params?.arguments?.who ?? "world"}` } }] };
            } else if (j.method === "ping") {
              result = {};
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result }));
          });
          return;
        }
        res.writeHead(404).end();
      } catch (e) {
        res.writeHead(500).end((e as Error).message);
      }
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      state.url = `http://127.0.0.1:${port}/sse`;
      state.close = async () => {
        state.closeStream();
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((r) => server.close(() => r()));
      };
      resolve(state);
    });
  });
}