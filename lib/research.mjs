// Research orchestration — Buddy as a high-level autonomous research coordinator.
//
// ResearchSession drives an orchestrator Claude turn that spawns parallel
// specialist sub-agents, collects their results, and iterates until the research
// objective is satisfied (or safety limits are reached).
//
// All progress is streamed via an emit() callback (SSE-friendly JSON objects).

import { runTurn, callAnthropicOnce } from "./anthropic.mjs";
import { TOOL_DEFS } from "./tools.mjs";
import { classify } from "./methodologies.mjs";
import { SCREEN_GUIDANCE, KERNEL_RE_GUIDANCE, KERNEL_VR_GUIDANCE } from "./persona.mjs";

const MAX_ORCHESTRATOR_ROUNDS = 15;
const MAX_SUBAGENTS_TOTAL = 30;
const MAX_SUBAGENT_ROUNDS = 20;
const MAX_CONCURRENT_SUBAGENTS = 8;
// Hard cap on simultaneous Corellium agent API calls across all sub-agents.
// Keeps the corelliumd agent from being overwhelmed when many agents fire
// parallel tool calls in the same round.
const MAX_CONCURRENT_API_CALLS = 6;

// How many chars of a sub-agent report flow back into the orchestrator's context.
// The orchestrator needs dense findings, not the full agent transcript. Keeping
// this tight is the main lever against orchestrator context bloat.
const MAX_REPORT_CHARS = 3000;

// After this many completed rounds, compress old tool_result content in the
// orchestrator history to a stub — the orchestrator has already seen those
// findings and they don't need to stay at full fidelity.
const COMPACT_AFTER_ROUND = 3;

// Join all text blocks from an assistant message's content array.
function extractText(content) {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .filter((b) => b && b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

// Compact tool_result content in old orchestrator history turns.
// Keeps the last `keepRounds` assistant+user pairs at full fidelity;
// replaces tool_result content in everything older with a short stub.
function compactOldToolResults(messages, keepRounds) {
  // Count assistant messages (each orchestrator round starts with one).
  // We want to compact everything except the last keepRounds assistant turns.
  let assistantsSeen = 0;
  const assistantCount = messages.filter((m) => m.role === "assistant").length;
  const compactBefore = assistantCount - keepRounds;
  if (compactBefore <= 0) return;

  for (const msg of messages) {
    if (msg.role === "assistant") assistantsSeen++;
    if (msg.role === "user" && assistantsSeen <= compactBefore && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === "tool_result" && typeof block.content === "string" && block.content.length > 120) {
          block.content = block.content.slice(0, 120) + " …[compacted]";
        }
      }
    }
  }
}

// Tool names the orchestrator may grant to sub-agents.
const KNOWN_AGENT_TOOLS = new Set(TOOL_DEFS.map((t) => t.name));

// Render the session ledger as a numbered list, capped so a long session can't
// blow the context budget (keeps the most recent facts if it overflows).
function formatLedger(ledger, maxChars = 4000) {
  if (!ledger.length) return "";
  const lines = ledger.map((f, i) => `${i + 1}. ${f}`);
  let text = lines.join("\n");
  if (text.length > maxChars) {
    const kept = [];
    let used = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      used += lines[i].length + 1;
      if (used > maxChars) break;
      kept.unshift(lines[i]);
    }
    text = `…[${ledger.length - kept.length} earlier fact(s) elided]\n` + kept.join("\n");
  }
  return text;
}

// Tools that mutate device state — calling one invalidates cached read results.
// The kdebug state-changers (attach/continue/step/interrupt/writes/breakpoints)
// move the target, so a subsequent kdebug_read_* must re-fetch.
const MUTATING_TOOLS = new Set([
  "app_action", "write_file", "write_frida_script", "frida_attach", "frida_kill",
  "create_hook", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  "kdebug_attach", "kdebug_detach", "kdebug_continue", "kdebug_step", "kdebug_interrupt",
  "kdebug_write_register", "kdebug_write_memory", "kdebug_set_breakpoint", "kdebug_remove_breakpoint",
  "kdebug_monitor",
]);

// Tools that contend for the device's single foreground / input focus. Only one
// sub-agent may drive these at a time, otherwise launching an app or sending a
// tap in agent B evicts the app agent A is observing. An agent that uses any of
// these holds an exclusive device lease for its whole lifetime (see _runSubagent).
// Note: device_screenshot is intentionally NOT here — observing the screen never
// evicts anyone, so read-only/watcher agents stay fully parallel.
// Kernel debugging FREEZES the entire device on attach, so every kdebug_* tool
// is foreground-exclusive — an agent that touches the debugger must own the
// device for its whole lifetime, even for read-only inspection.
const FOREGROUND_EXCLUSIVE_TOOLS = new Set([
  "app_action", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  "kdebug_attach", "kdebug_detach", "kdebug_status", "kdebug_read_registers", "kdebug_write_register",
  "kdebug_read_memory", "kdebug_write_memory", "kdebug_continue", "kdebug_step", "kdebug_interrupt",
  "kdebug_set_breakpoint", "kdebug_remove_breakpoint", "kdebug_monitor",
]);

// Does this allowed-tools list imply the agent needs interactive device control?
function needsForeground(toolNames) {
  return (toolNames || []).some((n) => FOREGROUND_EXCLUSIVE_TOOLS.has(n));
}

// Build orchestrator tool definitions dynamically so allowed_tools lists every
// tool (built-in + MCP) that sub-agents can be granted.
function buildOrchestratorTools(allToolDefs) {
  const allNames = allToolDefs.map((t) => t.name).join(", ");
  return [
    {
      name: "spawn_subagent",
      description:
        "Spawn a specialist sub-agent to carry out a focused task on the device. The agent runs autonomously and returns a text report. Spawn the FEWEST agents that cover the objective with non-overlapping scopes — only fan out when sub-tasks are genuinely independent, touch different data, and are each substantial. You may call this multiple times in one response — shared agents then run in parallel, while exclusive agents (those that drive the device UI) are automatically run one at a time. Each agent_id must be unique within this session.",
      input_schema: {
        type: "object",
        properties: {
          agent_id: {
            type: "string",
            description:
              "Short kebab-case label for this agent, e.g. 'process-scanner' or 'network-probe'. Must be unique.",
          },
          task_description: {
            type: "string",
            description:
              "Precise instructions for the agent. Include what to look for, which tools to use, and what to report back. When running alongside other agents, state what this agent OWNS and what it must NOT investigate, so its scope does not overlap with its siblings.",
          },
          allowed_tools: {
            type: "array",
            items: { type: "string" },
            description:
              "List of tool names this agent may use. Choose the minimal set needed. See the tool catalog in your system prompt. Available: " +
              allNames,
          },
          exclusivity: {
            type: "string",
            enum: ["exclusive", "shared"],
            description:
              "Whether this agent needs sole interactive control of the device. Use 'exclusive' for any task that launches/foregrounds an app or sends taps/swipes/text/buttons (e.g. stability checks, UI flows) — the device has ONE foreground, so these are run one-at-a-time and never interrupt each other. Use 'shared' for passive read-only tasks (reading logs/files, scanning existing processes, screenshots) — these run in parallel. If omitted, it is inferred from allowed_tools (any UI/app tool ⇒ exclusive).",
          },
          context: {
            type: "string",
            description:
              "Session context and SPECIFIC next-step guidance for THIS agent. Sub-agents start blank — they cannot see prior agents' reports or each other, only what you tell them. Put here the established facts it needs (addresses, KASLR slide, confirmed struct offsets, what earlier agents found), exactly what to do next and in what order, what NOT to re-derive, and what to report back. The shared session ledger is also given to it automatically; use this field for the task-specific guidance on top of that.",
          },
        },
        required: ["agent_id", "task_description", "allowed_tools"],
        additionalProperties: false,
      },
    },
    {
      name: "record_findings",
      description:
        "Record durable, established facts into the shared session ledger: anchors (kernel base, KASLR slide), confirmed struct offsets, key addresses, decisions, and conclusions that LATER agents must build on. The ledger is NEVER compacted away and is handed to every sub-agent you spawn — this is how knowledge accumulates across the session instead of being re-derived from scratch. Record a fact as soon as it is confirmed. Keep each fact short and self-contained.",
      input_schema: {
        type: "object",
        properties: {
          findings: {
            type: "array",
            items: { type: "string" },
            description:
              "Established facts, each a self-contained statement (e.g. 'kernel base = 0xfffffff007004000, KASLR slide = 0', 'proc.p_pid at offset 0x60 — confirmed by spawning a process and diffing memory').",
          },
        },
        required: ["findings"],
        additionalProperties: false,
      },
    },
    {
      name: "mark_objective_complete",
      description:
        "Signal that the research objective has been fully addressed. Call this once you have gathered and synthesized all necessary findings. The session will end after this call.",
      input_schema: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description: "Comprehensive narrative summary of all findings.",
          },
          key_findings: {
            type: "array",
            items: { type: "string" },
            description: "Bullet-list of the most important individual findings.",
          },
        },
        required: ["summary", "key_findings"],
        additionalProperties: false,
      },
    },
  ];
}

function orchestratorSystemPrompt(instanceSummary, allToolDefs, methodologyBody) {
  const toolCatalog = allToolDefs
    .map((t) => `  - ${t.name}: ${t.description.split(".")[0]}`)
    .join("\n");
  const methodologySection = methodologyBody
    ? `\n\n# Suggested approach\n${methodologyBody}`
    : "";
  return `You are Buddy in Research Orchestrator mode. You have been given a research objective about a Corellium virtual device.

# Your role
You coordinate a fleet of specialist sub-agents that interact with the device. You do NOT call device tools directly — instead, spawn sub-agents with clear, narrow tasks.

# The device you are researching
${instanceSummary}

# Tool catalog (for sub-agents)
When spawning agents, choose allowed_tools from this list. Pick the minimal set each agent needs.
${toolCatalog}

# How to orchestrate
Default to the FEWEST agents that fully cover the objective. More agents is not better — overlapping or trivially-small agents waste device time, tokens, and produce redundant reports. Before spawning, decide how many agents the objective actually needs:

- Use a SINGLE agent when the work is sequential (each step depends on the previous one), narrow/exploratory ("what does this app do?"), or small enough that one thorough agent beats several shallow ones. A single agent keeps a coherent working context and avoids re-deriving the same baseline facts.
- Device-driving work does NOT parallelize. The live device exposes ONE agent channel and ONE foreground, and most Corellium device calls assume a single driver. Multiple agents launching apps, sending taps, or even reading device state at once gain no speed and can collide with or evict each other. Use ONE agent for a phase of device interaction — never spawn several just to "go faster" on the device. (Checking 5 apps for stability is sequential regardless: one agent looping through them is correct; 5 parallel agents would still run one app at a time, for no benefit.)
- Fan out to MULTIPLE agents ONLY when sub-tasks run against DIFFERENT, non-contending backends — e.g. one agent statically analyzing a binary (disarm: hunting a function or string, which runs OFF the live device) while another interacts with a database; or off-device analysis alongside on-device inspection. The win comes from working separate subsystems at once, NOT from splitting one subsystem's work. When you do fan out, the tasks must also be independent (none needs another's findings) and disjoint (no overlapping scope).
- Carve disjoint scopes. If two agents would both pull the process list or both poke at the same app, that is overlap (and contention) — merge them into one agent instead.

# Session memory & guiding sub-agents (IMPORTANT)
Sub-agents are STATELESS. Each one starts knowing only what you put in its task_description and context — it cannot see prior agents' reports, the other agents, or anything you learned earlier. If you don't carry knowledge forward, every agent re-derives the same baseline (re-finds the kernel base, re-scans the same process list) and the session stalls. You have two instruments to prevent that:

- **record_findings** — as soon as a fact is confirmed (an address, the KASLR slide, a struct offset, a decision), record it. The ledger is durable: it is NOT compacted away as the conversation grows, and a copy is given to every sub-agent you spawn. This is your long-term memory; use it so you can still give precise guidance ten rounds later.
- **spawn_subagent's \`context\` field** — give each new agent the specific established facts it needs plus CONCRETE next-step guidance: what to do, in what order, what NOT to re-derive, what to report. Don't just restate the objective — tell it exactly how to advance from where the team already is.

# Dependencies (IMPORTANT)
Spawn dependent tasks sequentially, not together. If task B needs what task A discovers (e.g. A finds the target app's bundle id, B traces that app), spawn A alone, read its report, record the key facts, THEN spawn B with those facts in its context and task_description. Only spawn agents together in one turn when none of them needs another's output. (This is about information dependency — it is separate from device contention, which the session serializes for you automatically; see below.)

# Mechanics
- Make agent_ids short and descriptive (e.g. "process-scanner", "net-listener-check", "crash-log-reviewer").
- Give each agent precise instructions: what to look for, which specific tools to call, what to include in its report.
- After receiving sub-agent reports, synthesize them and spawn follow-up agents only if real gaps remain.
- When the objective is fully satisfied, call mark_objective_complete with a thorough summary and key_findings list.
- Do not describe what you are about to do — just call the tools.

# Device concurrency (IMPORTANT)
The device has a SINGLE foreground — only one app can be frontmost and only one
agent can drive the UI at a time. If two agents launch apps or send taps at once,
each evicts the other and their observations are corrupted.
- Mark any agent that launches/foregrounds an app or sends taps/swipes/text/buttons
  (stability checks, UI flows, "open the app and watch it") as exclusivity:"exclusive".
- Mark passive read-only agents (reading logs, files, crash reports, scanning the
  existing process list, screenshots) as exclusivity:"shared".
- Prefer a SINGLE exclusive agent for a phase of device interaction. Sequential UI
  work — checking several apps in turn, walking one app's flow — belongs in one
  agent, not many (see "Device-driving work does NOT parallelize" above).
- If you genuinely do spawn more than one exclusive agent, you do NOT need to
  serialize them manually: the session runs exclusive agents one-at-a-time (each
  gets the device to itself for its whole task) while shared agents run in parallel.
  This automatic serialization only prevents device collisions — it gives NO speed
  benefit and is not a reason to fan out device work, and it does NOT remove the
  need to spawn information-dependent tasks sequentially (see Dependencies above).

# Safety
If you have already spawned many agents and the objective feels substantially addressed, prefer completing over spawning more.${methodologySection}`;
}

function subagentSystemPrompt(taskDescription, instanceSummary, toolDefs, session = {}) {
  const { ledger = [], context = "" } = session;
  const toolList = toolDefs.length
    ? toolDefs.map((t) => `  - ${t.name}: ${t.description.split(".")[0]}`).join("\n")
    : "  (none assigned)";
  // Session memory: established facts from earlier agents + the orchestrator's
  // task-specific guidance. This is what stops each agent starting from scratch.
  const ledgerText = formatLedger(ledger);
  const ledgerSection = ledgerText
    ? `\n\n# What the team has already established (build on this — do NOT re-derive it)\n${ledgerText}`
    : "";
  const contextSection = context && context.trim()
    ? `\n\n# Your guidance from the orchestrator (specific to this task)\n${context.trim()}`
    : "";
  // Only spend prompt budget on screen guidance for agents that can actually
  // touch the screen — readers (logs/files/frida) don't need it.
  const usesScreen = toolDefs.some((t) =>
    t.name === "device_tap" || t.name === "device_swipe" || t.name === "device_screenshot"
  );
  const screenSection = usesScreen ? `\n\n${SCREEN_GUIDANCE}` : "";
  // Agents granted any kdebug_* tool get the kernel-RE methodology plus the
  // strategic vulnerability-research reference.
  const usesKdebug = toolDefs.some((t) => t.name.startsWith("kdebug_"));
  const kernelSection = usesKdebug ? `\n\n${KERNEL_RE_GUIDANCE}\n\n${KERNEL_VR_GUIDANCE}` : "";
  return `You are a specialist research agent running inside Corellium Buddy, part of a coordinated session run by an orchestrator.

# Your single objective
${taskDescription}

# The device you are operating on
${instanceSummary}${ledgerSection}${contextSection}

# Tools you have access to
${toolList}

# Instructions
- Use your tools proactively. Pull data; don't just describe what you could do.
- Build on what the team has already established (above) — do NOT spend tool calls re-deriving facts you were given. Follow the orchestrator's guidance; only diverge if it is clearly wrong given what you observe.
- NEVER call the same tool with the same arguments more than once — you already have that result.
- Choose the most direct tool for each piece of information you need.
- Be thorough but focused — only report findings relevant to your objective.
- When you have no further useful steps, stop. Your final text response is your complete report to the orchestrator.
- Report the NEW facts you established (addresses, offsets, confirmations) crisply and up front so the orchestrator can record them — don't bury them or merely restate what you were already told.${screenSection}${kernelSection}`;
}

// Simple async semaphore to cap concurrent sub-agent invocations.
class Semaphore {
  constructor(max) {
    this.max = max;
    this.count = 0;
    this.queue = [];
  }
  acquire() {
    if (this.count < this.max) {
      this.count++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }
  release() {
    this.count--;
    if (this.queue.length) {
      this.count++;
      this.queue.shift()();
    }
  }
  // True when a fresh acquire() would have to queue (resource is fully held).
  get busy() {
    return this.count >= this.max;
  }
}

export class ResearchSession {
  constructor({ apiKey, model, baseUrl, instanceSummary, allToolDefs, dispatch, emit, signal, runTurn: runTurnImpl }) {
    // Injectable so tests can drive sub-agents without a live model/device.
    this.runTurn = runTurnImpl || runTurn;
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = baseUrl;
    this.instanceSummary = instanceSummary;
    this.allToolDefs = allToolDefs; // TOOL_DEFS + MCP tools
    this.dispatch = dispatch;
    this.emit = emit;
    this.signal = signal; // AbortSignal
    this.subagentCount = 0;
    this.semaphore = new Semaphore(MAX_CONCURRENT_SUBAGENTS);
    this.apiSemaphore = new Semaphore(MAX_CONCURRENT_API_CALLS);
    // Single-holder lease over the device's foreground / input focus. An agent
    // that drives the UI holds this for its whole lifetime so concurrent agents
    // can't evict each other's apps. Acquired in a consistent order (after the
    // sub-agent semaphore) to stay deadlock-free.
    this.deviceLock = new Semaphore(1);
    this.complete = false; // set by mark_objective_complete
    this.completionResult = null;
    this.completedReports = []; // accumulate agent findings for fallback summary
    // Durable shared-session ledger: established facts (anchors, offsets,
    // confirmed structures, decisions) the orchestrator records so they survive
    // history compaction and are handed to every sub-agent. This is the session
    // memory that stops sub-agents from re-deriving the same baseline each time.
    this.ledger = [];
    // Cumulative Anthropic token usage across the orchestrator and every
    // sub-agent, so the UI can show how much a session is burning.
    this.usage = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
  }

  // Fold one API call's usage into the running total and emit the cumulative
  // figure. Anthropic reports the uncached prompt size as input_tokens, with
  // cached reads/writes broken out separately.
  _addUsage(usage) {
    if (!usage) return;
    this.usage.input += usage.input_tokens || 0;
    this.usage.output += usage.output_tokens || 0;
    this.usage.cacheRead += usage.cache_read_input_tokens || 0;
    this.usage.cacheCreate += usage.cache_creation_input_tokens || 0;
    this.usage.total =
      this.usage.input + this.usage.output + this.usage.cacheRead + this.usage.cacheCreate;
    this.emit({ type: "usage", usage: { ...this.usage } });
  }

  async run(objective, priorContext) {
    this.emit({ type: "research_start", objective });

    const firstMessage = priorContext
      ? `${priorContext}\n\n---\nFollow-up objective: ${objective}`
      : objective;
    const orchestratorMessages = [{ role: "user", content: firstMessage }];
    const methodology = classify(objective);
    this.emit({ type: "methodology_selected", name: methodology.name });
    const orchestratorBaseSystem = orchestratorSystemPrompt(this.instanceSummary, this.allToolDefs, methodology.body);

    for (let round = 0; round < MAX_ORCHESTRATOR_ROUNDS; round++) {
      if (this.signal?.aborted) break;
      if (this.complete) break;

      // Inject a countdown warning when approaching the round limit so the
      // orchestrator knows to synthesize and complete rather than spawn more.
      // IMPORTANT: append to the last user message (tool_results) rather than
      // pushing a new one — the Anthropic API rejects consecutive user messages.
      const remaining = MAX_ORCHESTRATOR_ROUNDS - round;
      if (remaining <= 3) {
        const warning =
          `[System: ${remaining} orchestrator round${remaining === 1 ? "" : "s"} remaining. ` +
          `You MUST call mark_objective_complete now using the findings gathered so far. ` +
          `Do not spawn more agents.]`;
        const last = orchestratorMessages[orchestratorMessages.length - 1];
        if (last?.role === "user") {
          if (Array.isArray(last.content)) {
            last.content.push({ type: "text", text: warning });
          } else if (typeof last.content === "string") {
            // Wrap the plain string + warning into an array so it stays one message.
            last.content = [
              { type: "text", text: last.content },
              { type: "text", text: warning },
            ];
          }
        }
        // If the last message is from the assistant (shouldn't happen here but
        // guard anyway), we intentionally skip — never push consecutive user msgs.
      }

      // Rebuild the system prompt each round so the durable ledger rides along
      // even after old tool_results (the sub-agent reports) get compacted out of
      // the message history — this is the orchestrator's long-term memory.
      const orchestratorSystem = this.ledger.length
        ? `${orchestratorBaseSystem}\n\n# Established findings (durable session memory — build on these; do NOT re-derive them)\n${formatLedger(this.ledger)}`
        : orchestratorBaseSystem;

      // Single orchestrator API call — may return multiple tool_use blocks.
      let orchestratorContent = null;
      let stopReason = null;

      try {
        const result = await this._callOrchestrator(
          orchestratorSystem,
          orchestratorMessages,
          (text) => this.emit({ type: "orchestrator_text", text })
        );
        orchestratorContent = result.content;
        stopReason = result.stopReason;
        this._addUsage(result.usage);
        orchestratorMessages.push({ role: "assistant", content: orchestratorContent });
      } catch (e) {
        if (this.signal?.aborted) break;
        this.emit({ type: "error", message: `Orchestrator error: ${e.message}` });
        break;
      }

      if (stopReason !== "tool_use") {
        // The orchestrator ended its turn with a natural-language answer
        // instead of calling mark_objective_complete. That's a legitimate
        // "I'm done" signal — treat its final text as the completion summary
        // rather than reporting a (misleading) iteration-limit failure.
        const finalText = extractText(orchestratorContent);
        if (!this.complete) {
          this.complete = true;
          this.completionResult = { summary: finalText, key_findings: [] };
          this.emit({
            type: "research_complete",
            summary: finalText || "Research complete.",
            keyFindings: [],
            reason: "complete",
          });
        }
        break;
      }

      const toolUses = orchestratorContent.filter((b) => b.type === "tool_use");

      // Emit tool events before running so the UI can show what's happening.
      for (const tu of toolUses) {
        this.emit({ type: "orchestrator_tool", name: tu.name, input: tu.input });
      }

      // Dispatch all tool calls in parallel.
      const toolResults = await Promise.all(
        toolUses.map(async (tu) => {
          const result = await this._dispatchOrchestratorTool(tu.name, tu.input || {});
          return {
            type: "tool_result",
            tool_use_id: tu.id,
            content: result.content,
            is_error: !result.ok,
          };
        })
      );

      orchestratorMessages.push({ role: "user", content: toolResults });

      // Compact old tool_result messages so early rounds don't keep consuming
      // tokens. We keep the last COMPACT_AFTER_ROUND user/assistant pairs at
      // full fidelity; everything older gets its tool_result content replaced
      // with a one-liner stub. The orchestrator has already acted on those
      // findings — it only needs the stub as an anchor for the message IDs.
      if (round >= COMPACT_AFTER_ROUND) {
        compactOldToolResults(orchestratorMessages, COMPACT_AFTER_ROUND);
      }

      if (this.complete) break;
    }

    if (!this.complete) {
      // Hit round limit — build a fallback summary from completed agent reports.
      const agentSummaries = this.completedReports.map(
        ({ agentId, summary }) => `**${agentId}**: ${summary}`
      );
      const fallbackSummary = agentSummaries.length
        ? agentSummaries.join("\n\n")
        : "No agent findings were collected before the session limit was reached.";
      this.emit({
        type: "research_complete",
        summary: fallbackSummary,
        keyFindings: [],
        reason: "limit_reached",
      });
    }

    this.emit({ type: "done" });
  }

  async _callOrchestrator(system, messages, onText) {
    return callAnthropicOnce({
      apiKey: this.apiKey,
      model: this.model,
      baseUrl: this.baseUrl,
      system,
      messages,
      tools: buildOrchestratorTools(this.allToolDefs),
      onText,
      signal: this.signal,
    });
  }

  async _dispatchOrchestratorTool(name, input) {
    if (name === "mark_objective_complete") {
      this.complete = true;
      this.completionResult = input;
      this.emit({
        type: "research_complete",
        summary: input.summary || "",
        keyFindings: input.key_findings || [],
        reason: "complete",
      });
      return { ok: true, content: "Objective marked complete." };
    }

    if (name === "record_findings") {
      const findings = Array.isArray(input.findings) ? input.findings.filter((f) => typeof f === "string" && f.trim()) : [];
      if (!findings.length) return { ok: false, content: "record_findings requires a non-empty findings array of strings." };
      this.ledger.push(...findings.map((f) => f.trim()));
      this.emit({ type: "findings_recorded", findings, total: this.ledger.length });
      return { ok: true, content: `Recorded ${findings.length} finding(s); the session ledger now holds ${this.ledger.length}. They will be given to every sub-agent you spawn.` };
    }

    if (name === "spawn_subagent") {
      const { agent_id, task_description, allowed_tools, exclusivity, context } = input;
      if (!agent_id || !task_description) {
        return { ok: false, content: "spawn_subagent requires agent_id and task_description." };
      }
      if (this.subagentCount >= MAX_SUBAGENTS_TOTAL) {
        return { ok: false, content: "Sub-agent limit reached. Complete the objective with findings gathered so far." };
      }
      this.subagentCount++;
      const report = await this._runSubagent(agent_id, task_description, allowed_tools || [], exclusivity, context);
      const capped =
        report.length > MAX_REPORT_CHARS
          ? report.slice(0, MAX_REPORT_CHARS) + `\n…[report truncated at ${MAX_REPORT_CHARS} chars]`
          : report;
      return { ok: true, content: capped };
    }

    return { ok: false, content: `Unknown orchestrator tool: ${name}` };
  }

  async _runSubagent(agentId, taskDescription, allowedToolNames, exclusivity, context) {
    // Effective exclusivity: honor an explicit "exclusive", otherwise infer from
    // the tool set. A task with any foreground/UI tool is treated as exclusive
    // even if the orchestrator labeled it "shared" — that mislabel is exactly the
    // bug we're guarding against.
    const exclusive = exclusivity === "exclusive" || needsForeground(allowedToolNames);
    this.emit({ type: "subagent_start", agentId, task: taskDescription, exclusivity: exclusive ? "exclusive" : "shared" });

    await this.semaphore.acquire();
    // Tracks whether THIS agent currently holds the device lease, so it acquires
    // at most once and releases exactly once. Closed over by memoDispatch + finally.
    let holdsDevice = false;
    const acquireDevice = async () => {
      if (holdsDevice) return;
      if (this.deviceLock.busy) this.emit({ type: "subagent_status", agentId, status: "waiting_for_device" });
      await this.deviceLock.acquire();
      holdsDevice = true;
      this.emit({ type: "subagent_status", agentId, status: "running" });
    };
    try {
      // Exclusive agents take the device up front (before any model call) so they
      // run strictly one-at-a-time with no wasted orchestration rounds.
      if (exclusive) await acquireDevice();
      // Filter tool defs to only the requested names.
      const allowed = new Set(
        allowedToolNames.filter((n) => KNOWN_AGENT_TOOLS.has(n) || n.startsWith("mcp__"))
      );
      const agentToolDefs = this.allToolDefs.filter((t) => allowed.has(t.name));

      const system = subagentSystemPrompt(taskDescription, this.instanceSummary, agentToolDefs, {
        ledger: this.ledger,
        context,
      });
      const messages = [{ role: "user", content: "Begin your research task." }];

      // Memoize read-only tool calls so repeated identical invocations are free.
      // Any mutating tool call (tap, write, etc.) wipes the cache so subsequent
      // reads reflect the new device state.
      const resultCache = new Map();
      const memoDispatch = async (name, input) => {
        // Safety net: any foreground/UI tool seizes the device lease for the rest
        // of this agent's life, even if the agent was (mis)labeled shared. Acquired
        // before the semaphore-guarded dispatch to keep lock ordering consistent.
        if (FOREGROUND_EXCLUSIVE_TOOLS.has(name)) await acquireDevice();
        if (MUTATING_TOOLS.has(name)) {
          resultCache.clear();
          // Mutating calls still go through the global API semaphore.
          await this.apiSemaphore.acquire();
          try {
            return await this.dispatch(name, input);
          } finally {
            this.apiSemaphore.release();
          }
        }
        const key = `${name}:${JSON.stringify(input)}`;
        if (resultCache.has(key)) return resultCache.get(key);
        await this.apiSemaphore.acquire();
        try {
          // Check cache again after acquiring — another agent may have fetched it.
          if (resultCache.has(key)) return resultCache.get(key);
          const result = await this.dispatch(name, input);
          resultCache.set(key, result);
          return result;
        } finally {
          this.apiSemaphore.release();
        }
      };

      let lastText = "";
      const onEvent = (event) => {
        if (event.type === "text") {
          lastText += event.text;
          this.emit({ type: "subagent_text", agentId, text: event.text });
        } else if (event.type === "tool_use") {
          this.emit({ type: "subagent_tool", agentId, name: event.name });
        } else if (event.type === "usage") {
          this._addUsage(event.usage);
        }
      };

      const finalHistory = await this.runTurn({
        apiKey: this.apiKey,
        model: this.model,
        baseUrl: this.baseUrl,
        system,
        messages,
        tools: agentToolDefs,
        dispatch: memoDispatch,
        onEvent,
        maxRounds: MAX_SUBAGENT_ROUNDS,
        signal: this.signal,
      });

      // Extract the sub-agent's final text from the last assistant message.
      const lastAssistant = [...finalHistory].reverse().find((m) => m.role === "assistant");
      let summary = "";
      if (lastAssistant) {
        const content = Array.isArray(lastAssistant.content)
          ? lastAssistant.content
          : [{ type: "text", text: lastAssistant.content }];
        summary = content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
      }
      if (!summary) summary = "(No findings reported.)";

      this.completedReports.push({ agentId, summary });
      this.emit({ type: "subagent_complete", agentId, summary });
      return summary;
    } catch (e) {
      const msg = e.message || String(e);
      this.emit({ type: "subagent_error", agentId, error: msg });
      return `Agent ${agentId} failed: ${msg}`;
    } finally {
      if (holdsDevice) this.deviceLock.release();
      this.semaphore.release();
    }
  }
}
