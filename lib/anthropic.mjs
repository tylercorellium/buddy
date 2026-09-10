// Streaming Anthropic Messages client + tool-use loop.
//
// Runs one "turn" which may involve several tool round-trips. Streams text and
// tool activity to the caller via onEvent, then returns the full updated
// message history so the browser can persist it for the next turn.
//
// Prompt caching: a cache_control breakpoint is placed on the system prompt and
// on the last tool definition, so the large, stable prefix (system + tools) is
// cached across turns.

const DEFAULT_BASE_URL = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_TOOL_ROUNDS = 12;
const MAX_TOKENS = 8192;

// Resolve the Messages endpoint from an optional base-URL override (per-user,
// else the ANTHROPIC_BASE_URL env, else Anthropic's public API). Tolerates a
// bare API root, a `…/v1`, or an already-complete `…/v1/messages`.
function messagesEndpoint(baseUrl) {
  const b = (baseUrl || process.env.ANTHROPIC_BASE_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  if (/\/v1\/messages$/.test(b)) return b;
  if (/\/v1$/.test(b)) return `${b}/messages`;
  return `${b}/v1/messages`;
}

function cachedTools(tools) {
  const out = tools.map((t) => ({ ...t }));
  // Cache breakpoint on the final tool → caches system + entire tools block.
  if (out.length) {
    out[out.length - 1] = { ...out[out.length - 1], cache_control: { type: "ephemeral" } };
  }
  return out;
}

async function callAnthropic({ apiKey, model, system, messages, tools, baseUrl, signal }) {
  const res = await fetch(messagesEndpoint(baseUrl), {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_TOKENS,
      stream: true,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: cachedTools(tools),
      messages,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    const e = new Error(
      `Anthropic API error ${res.status}: ${text.slice(0, 400) || res.statusText}`
    );
    e.status = res.status;
    throw e;
  }
  return res.body;
}

// Single API call (no tool-use loop). Streams text via onText, returns
// { content, stopReason }. Used by the research orchestrator.
export async function callAnthropicOnce({ apiKey, model, system, messages, tools, baseUrl, onText, signal }) {
  const body = await callAnthropic({ apiKey, model, system, messages, tools, baseUrl, signal });
  return consumeStream(body, onText || (() => {}));
}

// Parse the SSE stream into assistant content blocks, emitting text deltas via
// onText. Returns { content, stopReason, usage }.
async function consumeStream(body, onText) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  const blocks = []; // assembled content blocks
  let stopReason = null;
  let usage = null;
  const partialJson = {}; // index -> accumulated input_json string

  const handleEvent = (event) => {
    const { type } = event;
    if (type === "content_block_start") {
      blocks[event.index] = structuredClone(event.content_block);
      if (event.content_block.type === "tool_use") partialJson[event.index] = "";
    } else if (type === "content_block_delta") {
      const d = event.delta;
      if (d.type === "text_delta") {
        blocks[event.index].text = (blocks[event.index].text || "") + d.text;
        onText(d.text);
      } else if (d.type === "input_json_delta") {
        partialJson[event.index] += d.partial_json || "";
      }
    } else if (type === "content_block_stop") {
      const b = blocks[event.index];
      if (b && b.type === "tool_use") {
        try {
          b.input = partialJson[event.index] ? JSON.parse(partialJson[event.index]) : {};
        } catch {
          b.input = {};
        }
      }
    } else if (type === "message_delta") {
      if (event.delta && event.delta.stop_reason) stopReason = event.delta.stop_reason;
      if (event.usage) usage = event.usage;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const chunks = buf.split("\n\n");
    buf = chunks.pop(); // keep incomplete tail
    for (const chunk of chunks) {
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (event.type === "error") {
        throw new Error(event.error?.message || "Anthropic stream error");
      }
      handleEvent(event);
    }
  }
  return { content: blocks.filter(Boolean), stopReason, usage };
}

// Dispatch one assistant response's tool calls. When a terminal tool is present,
// it is the only call allowed to reach dispatch; sibling calls get error results.
export async function dispatchToolUses(toolUses, { dispatch, onEvent, terminalToolName } = {}) {
  for (const toolUse of toolUses) {
    onEvent({ type: "tool_use", id: toolUse.id, name: toolUse.name, input: toolUse.input });
  }
  const terminalUse = terminalToolName
    ? toolUses.find((toolUse) => toolUse.name === terminalToolName)
    : null;
  let terminalSucceeded = false;
  const toolResults = await Promise.all(toolUses.map(async (toolUse) => {
    const result = terminalUse && toolUse !== terminalUse
      ? { ok: false, content: `${toolUse.name} was not executed because ${terminalToolName} ended the turn` }
      : await dispatch(toolUse.name, toolUse.input || {});
    if (toolUse === terminalUse && result.ok) terminalSucceeded = true;
    onEvent({ type: "tool_result", id: toolUse.id, name: toolUse.name, ok: result.ok });
    return {
      type: "tool_result",
      tool_use_id: toolUse.id,
      content: result.content,
      is_error: !result.ok,
    };
  }));
  return { toolResults, terminalSucceeded };
}

// Run a full turn. messages is the prior history (will not be mutated).
// `tools` is the combined Anthropic tool-def list (built-in + MCP); `dispatch`
// (name, input) => { ok, content } executes a tool call.
// onEvent({type, ...}) receives: text, tool_use, tool_result, error.
// Returns the new full message history.
export async function runTurn({ apiKey, model, system, messages, tools, dispatch, onEvent, baseUrl, maxRounds, signal, terminalToolName }) {
  const history = messages.slice();
  const limit = maxRounds ?? MAX_TOOL_ROUNDS;

  for (let round = 0; round < limit; round++) {
    if (signal?.aborted) break;
    const body = await callAnthropic({ apiKey, model, system, messages: history, tools, baseUrl, signal });
    const { content, stopReason, usage } = await consumeStream(body, (text) =>
      onEvent({ type: "text", text })
    );
    if (usage) onEvent({ type: "usage", usage });

    history.push({ role: "assistant", content });

    if (stopReason !== "tool_use") {
      return history;
    }

    const toolUses = content.filter((b) => b.type === "tool_use");
    const result = await dispatchToolUses(toolUses, { dispatch, onEvent, terminalToolName });
    history.push({ role: "user", content: result.toolResults });
    if (result.terminalSucceeded) return history;
  }

  onEvent({
    type: "text",
    text: "\n\n_(Reached the tool-call limit for this turn. Ask me to continue.)_",
  });
  return history;
}
