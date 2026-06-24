// Tiny leveled logger for buddy. Zero dependencies (Node built-ins only).
//
// Output goes to stdout/stderr, which systemd captures into the journal under
// SyslogIdentifier=corellium-buddy. journald supplies timestamps, so we only
// emit `[level] message` (optionally `[level] [tag] message`).
//
// The active level is read once from BUDDY_LOG_LEVEL (default "info"); set it to
// "debug" to see the verbose lines, or "warn"/"error" to quiet the access log.
// This mirrors the existing BUDDY_MCP_DEBUG opt-in style.

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

const envLevel = String(process.env.BUDDY_LOG_LEVEL || "info").toLowerCase();
export const LEVEL = envLevel in LEVELS ? envLevel : "info";
const THRESHOLD = LEVELS[LEVEL];

function emit(level, tag, args) {
  if (LEVELS[level] > THRESHOLD) return;
  const prefix = tag ? `[${level}] [${tag}]` : `[${level}]`;
  // error/warn → stderr, info/debug → stdout.
  const sink = level === "error" || level === "warn" ? console.error : console.log;
  sink(prefix, ...args);
}

// A logger optionally namespaced by tag (e.g. createLogger("mcp") → "[info] [mcp] …").
export function createLogger(tag = null) {
  return {
    error: (...a) => emit("error", tag, a),
    warn: (...a) => emit("warn", tag, a),
    info: (...a) => emit("info", tag, a),
    debug: (...a) => emit("debug", tag, a),
  };
}

// Default, untagged logger.
export const log = createLogger();

// Compact, non-secret identity for log fields: first 8 chars of the identity.
// Identities are derived hashes, never tokens; truncating keeps lines scannable.
export function shortId(identity) {
  if (!identity) return "anon";
  return String(identity).slice(0, 8);
}
