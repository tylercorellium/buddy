// Minimal stdio MCP server for verifying buddy's MCP host.
// Implements initialize + tools/list + tools/call over newline-delimited
// JSON-RPC. Exposes two trivial tools: `echo` and `ping`.
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function send(o) {
  process.stdout.write(JSON.stringify(o) + "\n");
}

function handle({ id, method, params }) {
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "buddy-test", version: "1.0" },
      },
    });
  } else if (method === "notifications/initialized") {
    // notification: no reply
  } else if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Echo back the provided text.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
          },
          {
            name: "ping",
            description: "Returns a fixed greeting to prove the server is reachable.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    });
  } else if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (name === "echo") {
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `echo: ${args.text ?? ""}` }] } });
    } else if (name === "ping") {
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "pong — hello from the test MCP server" }] } });
    } else {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown tool: ${name}` } });
    }
  } else if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
  }
}
