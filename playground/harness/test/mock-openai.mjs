import http from "node:http";

function writeSse(res, payload) {
  res.write(`data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

export async function startMockOpenAiServer(options = {}) {
  const requests = [];
  const port = options.port ?? 0;
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {}
      requests.push(body);
      const script = options.script ?? defaultScript;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const toolMessages = messages.filter((m) => m.role === "tool").length;
      const step = script({ body, messages, toolMessages, requestIndex: requests.length - 1 });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      if (step.toolCall) {
        const call = step.toolCall;
        writeSse(res, {
          id: `chatcmpl-${requests.length}`,
          choices: [{
            index: 0,
            delta: {
              role: "assistant",
              content: step.text ?? "",
              tool_calls: [{
                index: 0,
                id: call.id ?? "call_1",
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
              }],
            },
            finish_reason: null,
          }],
        });
        writeSse(res, {
          id: `chatcmpl-${requests.length}`,
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        });
      } else {
        const text = step.text ?? "";
        const pieces = options.streamPieces === false ? [text] : text.match(/.{1,8}/gs) ?? [text];
        for (const piece of pieces) {
          writeSse(res, {
            id: `chatcmpl-${requests.length}`,
            choices: [{ index: 0, delta: { role: "assistant", content: piece }, finish_reason: null }],
          });
        }
        writeSse(res, {
          id: `chatcmpl-${requests.length}`,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          ...(step.usage ? { usage: step.usage } : {}),
        });
      }
      if (step.usage && step.toolCall) {
        writeSse(res, {
          id: `chatcmpl-${requests.length}`,
          choices: [],
          usage: step.usage,
        });
      }
      writeSse(res, "[DONE]");
      res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function defaultScript({ toolMessages }) {
  if (toolMessages > 0) {
    return {
      text: "Tool completed.",
      usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 },
    };
  }
  return {
    text: "Hello from mock Arc.",
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
  };
}
