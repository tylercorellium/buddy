// Buddy chat UI (runs inside the iframe, same-origin with the SPA).
// The animated ASCII mascot is the focus; chat is a thin layer around it.

// ---- Theme: match the Corellium app (light/dark), live ---------------------
function detectTheme() {
  // Most accurate: read the parent SPA's <html> class (same-origin iframe).
  try {
    const root = window.parent?.document?.documentElement;
    if (root) {
      if (root.classList.contains("dark")) return "dark";
      if (root.classList.contains("light")) return "light";
    }
  } catch { /* cross-origin or standalone */ }
  // Fallback: the theme the SPA persisted.
  try {
    let v = localStorage.getItem("@corellium/frontend:theme");
    if (v) {
      try { v = JSON.parse(v); } catch {}
      if (typeof v === "string") {
        if (/dark/i.test(v)) return "dark";
        if (/light/i.test(v)) return "light";
      }
    }
  } catch {}
  // Last resort: OS preference.
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function applyTheme() {
  document.body.classList.toggle("dark", detectTheme() === "dark");
}
function watchTheme() {
  applyTheme();
  // React to the user toggling the SPA theme while buddy is open.
  try {
    const root = window.parent?.document?.documentElement;
    if (root && window.MutationObserver) {
      new MutationObserver(applyTheme).observe(root, {
        attributes: true,
        attributeFilter: ["class"],
      });
    }
  } catch {}
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);
}

// ---- Mascots ---------------------------------------------------------------
// Each mascot is render(eyes, mouth) → multiline ASCII. Face tokens (eyes,
// mouth) are always exactly 3 chars so the art stays aligned as they animate.
const MASCOTS = {
  // Glitch Cat — hopping out of an open box. The default.
  // The face core (3 chars) is derived from the animated eyes/mouth tokens:
  //   eyeL + mouthChar + eyeR  →  e.g. 'o_o' (idle), 'oOo' (talk), '-_-' (blink)
  glitchcat: (e, m) => {
    const eye = (c) => (c === "o" ? "'" : c); // single-quote eyes at rest
    const core = eye(e[0]) + m[1] + eye(e[2]);
    return [
      "      ___^   ^_",
      "     /\\ (" + core + "*) \\",
      "     \\ \\_\\\\___\\_\\",
      "      \\/| u   u |\\",
      "        |_______|",
      "        <:_)~~~",
    ].join("\n");
  },

  // The original little robot.
  robot: (e, m) =>
    [
      "   .---------.",
      "   |  .---.  |",
      "   |  |" + e + "|  |",
      "   |  |" + m + "|  |",
      "   |  '---'  |",
      "   '----+----'",
      "      || ||",
      "   .--+ + +--.",
      "   |  B U D  |",
      "   |  D Y !  |",
      "   '---------'",
      "    /|     |\\",
      "   <_>     <_>",
    ].join("\n"),

  // A friendly ghost.
  ghost: (e, m) =>
    [
      "    .-~-.",
      "   / " + e + " \\",
      "   | " + m + " |",
      "   |     |",
      "   |     |",
      "    \\~^~/",
    ].join("\n"),

  // Corey — rectangular bump-eared creature in a long coat.
  // Signature: O mouth at rest (maps idle _ → O); wears a single-button coat.
  corey: (e, m) => {
    const L = e[0];
    const R = e[2];
    const mout = m === "\\_/" ? "u" : m[1] === "_" ? "O" : m[1];
    return [
      "  _     _  ",
      " | |   | | ",
      " | |___| | ",
      " |       | ",
      ` | ${L}   ${R} | `,
      ` |   ${mout}   | `,
      " |_______| ",
      "   /___\\   ",
      "  | [·] |  ",
      "   \\___/   ",
    ].join("\n");
  },
};
const DEFAULT_MASCOT = "glitchcat";

const FACES = {
  idle: ["o o", " _ "],
  blink: ["- -", " _ "],
  happy: ["^ ^", "\\_/"],
  think: ["· ·", " ~ "],
  work: ["x x", "==="],
};
const TALK_MOUTHS = [" o ", " O ", " _ ", "www"];

// Per-tab proactive hints. When the user switches device tabs, buddy chimes in
// with a contextual suggestion + a one-click action that runs it.
const TAB_HINTS = {
  console: { text: "👀 On the console — want me to summarize recent output or flag crashes/panics?", prompt: "Summarize the latest console log and flag anything suspicious, including any crashes or panics.", go: "summarize log" },
  "sys-console": { text: "👀 System console — I can summarize the output or watch for errors.", prompt: "Summarize the latest system console output and flag anything notable.", go: "summarize" },
  "sep-console": { text: "🔐 SEP console — I can summarize SEP output.", prompt: "Summarize the SEP console output and explain anything unusual.", go: "summarize" },
  frida: { text: "🧬 Frida — tell me a function or API to trace and I'll write & place a hook.", prompt: "Write a Frida script that hooks a function I'll specify and logs its arguments and return value, then place it on the device. Ask me which function to target.", go: "write a hook" },
  apps: { text: "📦 Apps — want me to list installed apps or launch/inspect one?", prompt: "List the installed apps and point out which look interesting to analyze.", go: "list apps" },
  "network-monitor": { text: "🌐 Network — I can start a capture and summarize what the device talks to.", prompt: "Start network monitoring and summarize the connections the device is making.", go: "start capture" },
  files: { text: "📁 Files — I can pull or inspect a file from the device.", prompt: "Help me inspect files on this device — suggest notable paths and offer to read one.", go: "browse files" },
  "kernel-hooks": { text: "🪝 Kernel hooks — I can help create a CodeHook at an address.", prompt: "Help me create a kernel CodeHook — ask me for the address, patch, and type.", go: "make a hook" },
  coretrace: { text: "🧵 CoreTrace — I can explain it and suggest what to trace.", prompt: "Explain how CoreTrace works here and suggest useful things to trace on this device.", go: "explain" },
  hypertrace: { text: "⚡ HyperTrace — want help setting up a trace?", prompt: "Explain HyperTrace and help me configure a useful trace.", go: "explain" },
  matrix: { text: "🧪 MATRIX — I can walk you through a security assessment.", prompt: "Walk me through running a MATRIX security assessment on this device.", go: "start assessment" },
  keychain: { text: "🔑 Keychain — I can help dump/inspect keychain items.", prompt: "Help me inspect the keychain items on this device.", go: "inspect keychain" },
};

const $ = (s) => document.querySelector(s);
const els = {
  mascot: $("#mascot"),
  status: $("#status"),
  stage: $("#stage"),
  sparkles: $("#sparkles"),
  speech: $("#speech"),
  speechText: $("#speech-text"),
  log: $("#log"),
  logBtn: $("#log-btn"),
  settings: $("#settings"),
  settingsBtn: $("#settings-btn"),
  apiKey: $("#api-key"),
  baseUrl: $("#base-url"),
  model: $("#model"),
  maxRounds: $("#max-rounds"),
  buddy: $("#buddy"),
  save: $("#save-settings"),
  note: $("#settings-note"),
  composer: $("#composer"),
  input: $("#input"),
  send: $("#send"),
  hud: $("#hud"),
  hudBtn: $("#hud-btn"),
  hintBtn: $("#hint-btn"),
  artifactsBtn: $("#artifacts-btn"),
  artifacts: $("#artifacts"),
  artifactsList: $("#artifacts-list"),
  artifactViewer: $("#artifact-viewer"),
  artifactViewerName: $("#artifact-viewer-name"),
  artifactViewerContent: $("#artifact-viewer-content"),
  artifactOpenBtn: $("#artifact-open-btn"),
  artifactViewerClose: $("#artifact-viewer-close"),
  historyBtn: $("#history-btn"),
  history: $("#history"),
  historyList: $("#history-list"),
  newChatBtn: $("#new-chat-btn"),
  lvl: $("#lvl"),
  ageChip: $("#age-chip"),
  xpChip: $("#xp-chip"),
  xpbar: document.querySelector(".xpbar i"),
  hintsToggle: $("#hints-toggle"),
  researchBtn: $("#research-btn"),
  researchModal: $("#research-modal"),
  researchInput: $("#research-input"),
  researchStartBtn: $("#research-start"),
  researchCancelBtn: $("#research-cancel"),
  research: $("#research"),
  researchTitle: $("#research-title"),
  researchTokens: $("#research-tokens"),
  researchStopBtn: $("#research-stop-btn"),
  researchBackBtn: $("#research-back-btn"),
  researchBody: $("#research-body"),
  researchList: $("#research-list"),
  researchListBody: $("#research-list-body"),
  researchNewBtn: $("#research-new-btn"),
};

// ---- Mascot controller -----------------------------------------------------
let mode = "idle";
let talkTimer = null;
let currentMascot = DEFAULT_MASCOT;
let curEyes = "o o";
let curMouth = " _ ";

function draw(eyes, mouth) {
  curEyes = eyes;
  curMouth = mouth;
  const render = MASCOTS[currentMascot] || MASCOTS[DEFAULT_MASCOT];
  els.mascot.textContent = render(eyes, mouth);
}
function setMascot(name) {
  if (MASCOTS[name]) {
    currentMascot = name;
    draw(curEyes, curMouth); // re-render current expression with the new body
  }
}
function face(name) {
  draw(FACES[name][0], FACES[name][1]);
}
// Neutral resting face.
function drawIdle() {
  face("idle");
}
function setMode(m) {
  mode = m;
  clearInterval(talkTimer);
  talkTimer = null;
  if (m === "talk") {
    let i = 0;
    talkTimer = setInterval(() => draw("o o", TALK_MOUTHS[i++ % TALK_MOUTHS.length]), 150);
  } else if (m === "idle") {
    drawIdle();
  } else if (FACES[m]) {
    face(m);
  } else {
    drawIdle();
  }
}
// Ambient blink while idle.
setInterval(() => {
  if (mode === "idle") {
    face("blink");
    setTimeout(() => mode === "idle" && drawIdle(), 140);
  }
}, 3500);

function setStatus(t) {
  els.status.textContent = t;
}

// Put the caret in the right place as soon as buddy opens.
function autoFocus() {
  const target = els.settings.classList.contains("hidden") ? els.input : els.apiKey;
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
}

function sparkle() {
  const glyphs = ["✦", "✧", "✨", "·", "✺"];
  const w = els.stage.clientWidth || 380;
  for (let n = 0; n < 9; n++) {
    const s = document.createElement("span");
    s.className = "spark";
    s.textContent = glyphs[n % glyphs.length];
    s.style.left = `${20 + Math.random() * (w - 40)}px`;
    s.style.bottom = `${60 + Math.random() * 120}px`;
    s.style.animationDelay = `${Math.random() * 0.35}s`;
    els.sparkles.appendChild(s);
    setTimeout(() => s.remove(), 1400);
  }
}

function entrance() {
  mode = "happy";
  face("happy");
  els.mascot.classList.add("enter");
  sparkle();
  setTimeout(() => els.mascot.classList.remove("enter"), 750);
  // Settle into the resting (idle) face after the greeting so the eyes show
  // as '_' at rest. Don't override if a chat already moved us off "happy".
  setTimeout(() => {
    if (mode === "happy") setMode("idle");
  }, 1600);
}

// ---- Tiny markdown ---------------------------------------------------------
function escapeHtml(s) {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}
function renderMarkdown(text) {
  const parts = text.split(/```/);
  let html = "";
  parts.forEach((chunk, i) => {
    if (i % 2 === 1) {
      html += `<pre><code>${escapeHtml(chunk.replace(/^[a-zA-Z0-9_-]*\n/, ""))}</code></pre>`;
    } else {
      let t = escapeHtml(chunk);
      t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      html += t;
    }
  });
  return html;
}

// ---- Speech bubble ---------------------------------------------------------
function showSpeech() {
  els.speech.classList.remove("hidden");
}
function setSpeech(text, streaming) {
  showSpeech();
  els.speechText.innerHTML =
    renderMarkdown(text) + (streaming ? '<span class="cursor">▌</span>' : "");
  els.speech.scrollTop = els.speech.scrollHeight;
}

// ---- Session context -------------------------------------------------------
function session() {
  try {
    const login = JSON.parse(localStorage.getItem("loginv2") || "{}");
    return {
      token: login?.token?.token || null,
      userId: login?.user?.id != null ? String(login.user.id) : null,
      email: login?.user?.email || null,
    };
  } catch {
    return { token: null, userId: null, email: null };
  }
}
const ctx = session();
const instanceId = new URLSearchParams(location.search).get("instanceId");

// ---- Transcript log (secondary) -------------------------------------------
let history = [];
function addLog(role, text) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;
  wrap.innerHTML = `<div class="who">${role === "user" ? ctx.email || "you" : "buddy"}</div><div class="bubble"></div>`;
  if (text != null) wrap.querySelector(".bubble").innerHTML = renderMarkdown(text);
  els.log.appendChild(wrap);
  els.log.scrollTop = els.log.scrollHeight;
  return wrap.querySelector(".bubble");
}
function addToolLog(name) {
  const d = document.createElement("div");
  d.className = "tool";
  d.innerHTML = `🔧 <span class="label">${name}</span> <span class="dot">…</span>`;
  els.log.appendChild(d);
  els.log.scrollTop = els.log.scrollHeight;
  return d;
}
function addError(msg) {
  const d = document.createElement("div");
  d.className = "err-banner";
  d.textContent = `⚠ ${msg}`;
  els.log.appendChild(d);
}

// ---- Key state -------------------------------------------------------------
async function loadKeyState() {
  if (!ctx.token) {
    setStatus("not logged in to Corellium");
    els.settings.classList.remove("hidden");
    return;
  }
  try {
    const r = await fetch(`/buddy/api/key?instanceId=${encodeURIComponent(instanceId || "")}`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "failed");
    if (data.model) els.model.value = data.model;
    if (data.baseUrl !== undefined) els.baseUrl.value = data.baseUrl;
    if (data.maxRounds) els.maxRounds.value = data.maxRounds;
    if (data.mascot) {
      els.buddy.value = data.mascot;
      setMascot(data.mascot);
    }
    if (!data.isSet) {
      setStatus("add your API key to begin →");
      face("think");
      mode = "think";
      els.settings.classList.remove("hidden");
    } else {
      setStatus("ask me anything about this device");
    }
  } catch (e) {
    setStatus(`error: ${e.message}`);
  }
}

async function saveSettings() {
  const body = {
    instanceId,
    model: els.model.value,
    mascot: els.buddy.value,
    // Always send (trimmed) so clearing the field removes the override.
    baseUrl: els.baseUrl.value.trim(),
  };
  if (els.maxRounds.value.trim()) body.maxRounds = Number(els.maxRounds.value.trim());
  if (els.apiKey.value.trim()) body.apiKey = els.apiKey.value.trim();
  els.note.textContent = "saving…";
  try {
    const r = await fetch("/buddy/api/key", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "failed");
    els.apiKey.value = "";
    els.note.textContent = data.isSet ? "saved ✓" : "model saved";
    if (data.isSet) {
      setStatus("ask me anything about this device");
      setMode("idle");
      setTimeout(() => els.settings.classList.add("hidden"), 500);
    }
  } catch (e) {
    els.note.textContent = `error: ${e.message}`;
  }
}

// ---- Pet (Tamagotchi) ------------------------------------------------------
// Buddy is nurtured purely by device interaction (tool calls + console
// activity), rewarded server-side. The UI just reflects + celebrates growth.
let lastXp = null;
let lastLevel = null;

function xpPop(text) {
  const el = document.createElement("div");
  el.className = "xp-pop";
  el.textContent = text;
  el.style.top = "30px";
  els.stage.appendChild(el);
  setTimeout(() => el.remove(), 1200);
}

function renderPet(p) {
  if (!p) return;
  els.lvl.textContent = "Lv" + p.level;
  els.xpChip.textContent = `Lv ${p.level} · ${p.xpInto}/${p.xpFor} XP`;
  els.ageChip.textContent = `age ${p.ageDays || 0}d`;
  if (els.xpbar) els.xpbar.style.width = Math.round((p.xpInto / p.xpFor) * 100) + "%";
  // Celebrate growth from device usage.
  if (lastXp != null && p.xp > lastXp) xpPop(`+${p.xp - lastXp} XP`);
  if (lastLevel != null && p.level > lastLevel && !busy) {
    setStatus(`level up! now Lv${p.level} 🎉`);
    setMode("happy");
    sparkle();
    setTimeout(() => mode === "happy" && setMode("idle"), 1500);
  }
  lastXp = p.xp;
  lastLevel = p.level;
}

async function fetchPet() {
  if (!ctx.token || !instanceId) return;
  try {
    const r = await fetch(`/buddy/api/pet?instanceId=${encodeURIComponent(instanceId)}`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    if (r.ok) renderPet(await r.json());
  } catch {
    /* non-fatal */
  }
}

// ---- Proactive context hints ----------------------------------------------
// Buddy chimes in when you switch device tabs, suggesting something useful for
// that context with a one-click action. Debounced, cooldown'd, and mutable.
// Opt-in: hints stay off until the user explicitly enables them.
let hintsOn = localStorage.getItem("buddy:hints") === "on";
let lastTab = null;
const hintedAt = {};
let hintTimer = null;

function onContext(tab) {
  if (!tab || tab === lastTab) return;
  lastTab = tab;
  clearTimeout(hintTimer);
  if (!hintsOn) return;
  hintTimer = setTimeout(() => maybeHint(tab), 1500); // let the user settle on the tab
}

function maybeHint(tab) {
  if (busy) return; // never interrupt an active chat
  const h = TAB_HINTS[tab];
  if (!h) return;
  const now = Date.now();
  if (hintedAt[tab] && now - hintedAt[tab] < 4 * 60000) return; // per-tab cooldown
  hintedAt[tab] = now;
  showSpeech();
  els.speechText.innerHTML = `💡 ${escapeHtml(h.text)} <button class="hint-go">→ ${escapeHtml(h.go || "do it")}</button>`;
  const btn = els.speechText.querySelector(".hint-go");
  if (btn) btn.onclick = () => sendMessage(h.prompt);
  setMode("happy");
  setTimeout(() => mode === "happy" && setMode("idle"), 1100);
}

function setHints(on) {
  hintsOn = on;
  localStorage.setItem("buddy:hints", on ? "on" : "off");
  els.hintBtn.classList.toggle("off", !on);
  els.hintBtn.title = `Proactive hints: ${on ? "on" : "off"}`;
  if (els.hintsToggle) els.hintsToggle.checked = on;
}

function readParentTab() {
  try {
    const m = window.parent.location.pathname.match(/\/devices\/[^/]+\/([^/?#]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// The host (embed.js) posts the active tab on navigation; same-origin only.
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin) return;
  const d = e.data;
  if (d && d.source === "corellium-buddy-host" && d.type === "context") onContext(d.tab || null);
});

// ---- Panel switching -------------------------------------------------------
// Only one of log / history / artifacts / research / research-list can be visible at once.
function showPanel(which) {
  els.log.classList.toggle("hidden", which !== "log");
  els.history.classList.toggle("hidden", which !== "history");
  els.artifacts.classList.toggle("hidden", which !== "artifacts");
  els.research.classList.toggle("hidden", which !== "research");
  els.researchList.classList.toggle("hidden", which !== "research-list");
}

// ---- Artifacts -------------------------------------------------------------
let currentArtifactId = null; // tracks which artifact is open in the viewer

async function loadArtifacts() {
  if (!ctx.token || !instanceId) {
    els.artifactsList.innerHTML = '<div class="artifacts-empty">open buddy from a device page to see artifacts</div>';
    return;
  }
  els.artifactsList.innerHTML = '<div class="artifacts-empty">loading…</div>';
  try {
    const r = await fetch(`/buddy/api/artifacts?instanceId=${encodeURIComponent(instanceId)}`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    renderArtifactList(await r.json());
  } catch (e) {
    els.artifactsList.innerHTML = `<div class="artifacts-empty">error: ${escapeHtml(e.message)}</div>`;
  }
}

function renderArtifactList(arts) {
  els.artifactsList.innerHTML = "";
  if (!arts.length) {
    els.artifactsList.innerHTML = '<div class="artifacts-empty">no artifacts yet — ask buddy to save a script or report</div>';
    return;
  }
  for (const art of arts) {
    const item = document.createElement("div");
    item.className = "art-item";
    const kb = (art.size / 1024).toFixed(1);
    item.innerHTML =
      `<div class="art-main">` +
      `<div class="art-name">${escapeHtml(art.name)}</div>` +
      `<div class="art-meta"><span class="art-type">${escapeHtml(art.type)}</span>${relativeTime(art.createdAt)} · ${kb} KB</div>` +
      `</div>` +
      `<button class="art-del" title="Delete">✕</button>`;
    item.querySelector(".art-main").onclick = () => openArtifactViewer(art.id, art.name);
    item.querySelector(".art-del").onclick = (e) => { e.stopPropagation(); deleteArtifactById(art.id, item); };
    els.artifactsList.appendChild(item);
  }
}

async function openArtifactViewer(artId, name) {
  if (!ctx.token) return;
  try {
    const r = await fetch(
      `/buddy/api/artifacts/${encodeURIComponent(artId)}?instanceId=${encodeURIComponent(instanceId || "")}`,
      { headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    if (!r.ok) throw new Error("failed to load");
    const art = await r.json();
    currentArtifactId = art.id;
    els.artifactViewerName.textContent = art.name;
    els.artifactViewerContent.textContent = art.content;
    els.artifactOpenBtn.onclick = () => {
      const url = `/buddy/artifacts/${artId}?instanceId=${encodeURIComponent(instanceId || "")}&token=${encodeURIComponent(ctx.token)}`;
      window.open(url, "_blank");
    };
    els.artifactViewer.classList.remove("hidden");
  } catch (e) {
    setStatus(`error: ${e.message}`);
  }
}

async function deleteArtifactById(artId, itemEl) {
  if (!ctx.token) return;
  try {
    await fetch(
      `/buddy/api/artifacts/${encodeURIComponent(artId)}?instanceId=${encodeURIComponent(instanceId || "")}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    itemEl.remove();
    if (!els.artifactsList.querySelector(".art-item")) {
      els.artifactsList.innerHTML = '<div class="artifacts-empty">no artifacts yet — ask buddy to save a script or report</div>';
    }
    if (artId === currentArtifactId) els.artifactViewer.classList.add("hidden");
  } catch { /* non-fatal */ }
}

// ---- Conversation history --------------------------------------------------
let convId = null;

function relativeTime(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

// Re-render the saved message history into #log on resume.
function renderMessagesIntoLog(messages) {
  for (const msg of messages) {
    if (msg.role === "user") {
      if (typeof msg.content === "string" && msg.content.trim()) addLog("user", msg.content);
    } else if (msg.role === "assistant") {
      const blocks = Array.isArray(msg.content) ? msg.content : [{ type: "text", text: msg.content }];
      const textParts = [];
      for (const block of blocks) {
        if (block.type === "text") textParts.push(block.text);
        else if (block.type === "tool_use") {
          const el = addToolLog(block.name);
          el.querySelector(".dot").textContent = "✓";
        }
      }
      if (textParts.length) addLog("assistant", textParts.join("\n"));
    }
  }
}

async function loadHistory() {
  if (!ctx.token || !instanceId) {
    els.historyList.innerHTML = '<div class="history-empty">open buddy from a device page to see history</div>';
    return;
  }
  els.historyList.innerHTML = '<div class="history-empty">loading…</div>';
  try {
    const r = await fetch(`/buddy/api/conversations?instanceId=${encodeURIComponent(instanceId)}`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const convs = await r.json();
    renderConvList(convs);
  } catch (e) {
    els.historyList.innerHTML = `<div class="history-empty">error: ${escapeHtml(e.message)}</div>`;
  }
}

function renderConvList(convs) {
  els.historyList.innerHTML = "";
  if (!convs.length) {
    els.historyList.innerHTML = '<div class="history-empty">no conversations with this device yet</div>';
    return;
  }
  for (const conv of convs) {
    const item = document.createElement("div");
    item.className = "conv-item";
    const turns = Math.floor(conv.messageCount / 2);
    item.innerHTML =
      `<div class="conv-main">` +
      `<div class="conv-title">${escapeHtml(conv.title)}</div>` +
      `<div class="conv-meta">${relativeTime(conv.updatedAt)} · ${turns} turn${turns !== 1 ? "s" : ""}</div>` +
      `</div>` +
      `<button class="conv-del" title="Delete">✕</button>`;
    item.querySelector(".conv-main").onclick = () => resumeConvById(conv.id, item);
    item.querySelector(".conv-del").onclick = (e) => { e.stopPropagation(); deleteConvById(conv.id, item); };
    els.historyList.appendChild(item);
  }
}

async function resumeConvById(id) {
  if (!ctx.token) return;
  try {
    const r = await fetch(
      `/buddy/api/conversations/${encodeURIComponent(id)}?instanceId=${encodeURIComponent(instanceId || "")}`,
      { headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    if (!r.ok) throw new Error("failed to load");
    const conv = await r.json();
    history = conv.messages || [];
    convId = conv.id;
    els.log.innerHTML = "";
    renderMessagesIntoLog(history);
    showPanel("log");
    els.log.scrollTop = els.log.scrollHeight;
    setStatus("conversation resumed");
  } catch (e) {
    setStatus(`error: ${e.message}`);
  }
}

async function deleteConvById(id, itemEl) {
  if (!ctx.token) return;
  try {
    await fetch(
      `/buddy/api/conversations/${encodeURIComponent(id)}?instanceId=${encodeURIComponent(instanceId || "")}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    itemEl.remove();
    if (!els.historyList.querySelector(".conv-item")) {
      els.historyList.innerHTML = '<div class="history-empty">no conversations with this device yet</div>';
    }
    if (id === convId) newChat();
  } catch { /* non-fatal */ }
}

function newChat() {
  history = [];
  convId = null;
  els.log.innerHTML = "";
  showPanel(null);
  setStatus("ask me anything about this device");
  els.input.focus();
}

// ---- Chat ------------------------------------------------------------------
let busy = false;

async function sendMessage(text) {
  if (busy || !text.trim()) return;
  if (!instanceId) return addError("Open buddy from a device page.");
  busy = true;
  els.send.disabled = true;
  els.settings.classList.add("hidden");

  addLog("user", text);
  history.push({ role: "user", content: text });

  setMode("think");
  setStatus("thinking…");
  els.speech.classList.add("hidden");

  let bubble = null; // log bubble for this assistant turn
  let assistantText = "";
  let started = false;

  try {
    const res = await fetch("/buddy/api/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId, messages: history, convId }),
    });
    if (!res.ok || !res.body) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const chunks = buf.split("\n\n");
      buf = chunks.pop();
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        let ev;
        try { ev = JSON.parse(payload); } catch { continue; }
        handleEvent(ev);
      }
    }
  } catch (e) {
    addError(e.message);
    setSpeech(`oops — ${e.message}`, false);
    setMode("idle");
  } finally {
    busy = false;
    els.send.disabled = false;
    els.input.focus();
  }

  function handleEvent(ev) {
    if (ev.type === "text") {
      if (!started) {
        started = true;
        assistantText = "";
        bubble = addLog("assistant", "");
        setMode("talk");
        setStatus("");
      }
      assistantText += ev.text;
      setSpeech(assistantText, true);
      if (bubble) bubble.innerHTML = renderMarkdown(assistantText);
    } else if (ev.type === "tool_use") {
      started = false; // next text begins a fresh assistant bubble
      setMode("work");
      setStatus(`🔧 ${ev.name}…`);
      const el = addToolLog(ev.name);
      el.dataset.id = ev.id;
    } else if (ev.type === "tool_result") {
      const el = [...els.log.querySelectorAll(".tool")].reverse().find((d) => d.dataset.id === ev.id);
      if (el) {
        el.querySelector(".dot").textContent = ev.ok ? "✓" : "✗";
        if (!ev.ok) el.classList.add("err");
      }
    } else if (ev.type === "done") {
      if (Array.isArray(ev.messages)) history = ev.messages;
      if (ev.convId) convId = ev.convId;
      if (assistantText) setSpeech(assistantText, false);
      if (ev.pet) renderPet(ev.pet); // helping buddy nourished it — bump the bars
      setStatus("ready.");
      setMode("happy");
      setTimeout(() => mode === "happy" && setMode("idle"), 1200);
    } else if (ev.type === "error") {
      addError(ev.message);
      setSpeech(`oops — ${ev.message}`, false);
      setMode("idle");
    }
  }
}

// ---- Research dashboard ----------------------------------------------------
// Sessions run detached on the server; the browser is just a viewer that
// subscribes to a session's event stream. Closing the window or switching
// devices only drops the subscriber — the run continues server-side and can be
// reattached from anywhere by the same identity.
let viewingSessionId = null; // session currently shown in #research-body

// id → { id, objective, startedAt, status, container, summary, keyFindings,
//        streaming (a stream reader is attached), loaded (terminal + replayed) }
const researchSessions = new Map();

function viewedContainer() {
  const s = researchSessions.get(viewingSessionId);
  return s ? s.container : null;
}

// Scroll the panel only if the event belongs to the session on screen.
function scrollResearchIfViewing(session) {
  if (session.id === viewingSessionId) {
    els.researchBody.scrollTop = els.researchBody.scrollHeight;
  }
}

// Compact token count: 950 → "950", 12300 → "12.3k", 4_500_000 → "4.5M".
function formatTokens(n) {
  if (!n || n < 0) return "0";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
}

// Update the header token badge for whichever session is on screen.
function updateResearchTokensHeader(session) {
  if (!session || session.id !== viewingSessionId) return;
  const total = session.usage?.total || 0;
  if (total > 0) {
    els.researchTokens.textContent = `⛁ ${formatTokens(total)} tok`;
    els.researchTokens.classList.remove("hidden");
  } else {
    els.researchTokens.classList.add("hidden");
  }
}

function openResearchSession(id) {
  const session = researchSessions.get(id);
  if (!session) return;
  viewingSessionId = id;
  els.researchBody.replaceChildren(session.container);
  const short = session.objective.length > 38
    ? session.objective.slice(0, 38) + "…"
    : session.objective;
  els.researchTitle.textContent = short;
  els.researchStopBtn.classList.toggle("hidden", session.status !== "running");
  updateResearchTokensHeader(session);
  // Pull the session's history/live stream if we haven't already. Running
  // sessions stay subscribed in the background so their cards keep updating.
  if (!session.loaded && !session.streaming) subscribeResearch(session);
}

// Fetch the server's session list and merge it into the local map so sessions
// survive reloads and appear across devices.
async function loadResearchList() {
  if (!instanceId || !ctx.token) return;
  try {
    const res = await fetch(`/buddy/api/research?instanceId=${encodeURIComponent(instanceId)}`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    if (!res.ok) return;
    const list = await res.json();
    for (const item of list) {
      const existing = researchSessions.get(item.id);
      if (existing) {
        // Don't clobber a session whose live stream is the source of truth.
        if (!existing.streaming) {
          existing.status = item.status;
          if (item.usage) existing.usage = item.usage;
        }
        continue;
      }
      const container = document.createElement("div");
      container.className = "rc-session-root";
      researchSessions.set(item.id, {
        id: item.id,
        objective: item.objective || "(untitled)",
        startedAt: item.startedAt || item.updatedAt || Date.now(),
        status: item.status,
        container,
        summary: item.summary || null,
        keyFindings: [],
        usage: item.usage || null,
        streaming: false,
        loaded: false,
      });
    }
  } catch { /* best-effort */ }
}

function renderResearchList() {
  const sessions = [...researchSessions.values()].sort((a, b) => b.startedAt - a.startedAt);
  if (!sessions.length) {
    els.researchListBody.innerHTML = '<div class="history-empty">no research sessions yet — click + new to start one</div>';
    return;
  }
  els.researchListBody.innerHTML = "";
  for (const s of sessions) {
    const item = document.createElement("div");
    item.className = "rs-item";
    const tok = s.usage?.total ? ` · ⛁ ${formatTokens(s.usage.total)} tok` : "";
    item.innerHTML =
      `<div class="rs-dot ${s.status}"></div>` +
      `<div class="rs-item-main">` +
      `<div class="rs-item-obj">${escapeHtml(s.objective)}</div>` +
      `<div class="rs-item-meta">${s.status}${tok} · ${relativeTime(s.startedAt)}</div>` +
      `</div>`;
    if (s.status === "running") {
      const abortBtn = document.createElement("button");
      abortBtn.className = "rs-abort";
      abortBtn.textContent = "■ abort";
      abortBtn.title = "Abort this research run";
      abortBtn.onclick = (e) => { e.stopPropagation(); abortResearchSession(s.id); };
      item.appendChild(abortBtn);
    }
    const delBtn = document.createElement("button");
    delBtn.className = "rs-delete";
    delBtn.textContent = "✕";
    delBtn.title = "Delete this research session";
    delBtn.onclick = (e) => { e.stopPropagation(); deleteResearchSession(s.id); };
    item.appendChild(delBtn);
    item.onclick = () => {
      openResearchSession(s.id);
      showPanel("research");
    };
    els.researchListBody.appendChild(item);
  }
}

// Abort a running session from the list (it may not be the one on screen).
// The run keeps going server-side until this fires, since closing the window
// no longer stops it.
async function abortResearchSession(id) {
  const session = researchSessions.get(id);
  setStatus("aborting…");
  try {
    await fetch("/buddy/api/research/stop", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: id, instanceId }),
    });
    if (session && !session.streaming) session.status = "stopped";
  } catch { /* best-effort; the stream/list will reflect the final state */ }
  setStatus("research aborted");
  await loadResearchList();
  renderResearchList();
}

// Delete a research session entirely (record + persisted file). The server
// aborts the run first if it's still live, so this also works on a running
// session. Removes it from the local map and re-renders the list.
async function deleteResearchSession(id) {
  const session = researchSessions.get(id);
  if (session?.status === "running" &&
      !confirm("This research run is still in progress. Delete it anyway?")) {
    return;
  }
  // Flag it so any background stream loop stops touching a deleted session.
  if (session) session.deleted = true;
  try {
    const res = await fetch(
      `/buddy/api/research/${id}?instanceId=${encodeURIComponent(instanceId)}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    if (session) session.deleted = false;
    setStatus(`delete failed: ${e.message}`);
    return;
  }
  researchSessions.delete(id);
  // If the deleted session was the one on screen, drop the view back to the list.
  if (viewingSessionId === id) {
    viewingSessionId = null;
    els.researchBody.replaceChildren();
  }
  setStatus("research deleted");
  renderResearchList();
}

function openResearchModal() {
  els.researchModal.classList.remove("hidden");
  setTimeout(() => els.researchInput.focus(), 50);
}

function closeResearchModal() {
  els.researchModal.classList.add("hidden");
}

function getOrCreateOrchestratorCard(container) {
  let card = container.querySelector(".rc-orchestrator");
  if (!card) {
    card = document.createElement("div");
    card.className = "rc-orchestrator";
    card.innerHTML =
      `<div class="rc-head"><em class="rc-chevron">▾</em> ⊚ orchestrator</div>` +
      `<div class="rc-body"></div>`;
    card.querySelector(".rc-head").addEventListener("click", () => toggleCard(card));
    container.prepend(card);
  }
  return card.querySelector(".rc-body");
}

// The shared session ledger: durable facts the orchestrator records via
// record_findings. Rendered as a persistent card just under the orchestrator so
// the user can watch session knowledge accumulate (and see what every sub-agent
// is being handed). Facts only ever append.
function getOrCreateLedgerCard(container) {
  let card = container.querySelector(".rc-ledger");
  if (!card) {
    card = document.createElement("div");
    card.className = "rc-ledger";
    card.innerHTML =
      `<div class="rc-head"><em class="rc-chevron">▾</em> ⊟ session ledger <span class="rc-ledger-count"></span></div>` +
      `<div class="rc-body"><ul class="rc-ledger-list"></ul></div>`;
    card.querySelector(".rc-head").addEventListener("click", () => toggleCard(card));
    // Place right after the orchestrator card if present, else at the top.
    const orch = container.querySelector(".rc-orchestrator");
    if (orch && orch.nextSibling) container.insertBefore(card, orch.nextSibling);
    else if (orch) container.appendChild(card);
    else container.prepend(card);
  }
  return card;
}

function addLedgerFindings(container, findings, total) {
  if (!Array.isArray(findings) || !findings.length) return;
  const card = getOrCreateLedgerCard(container);
  const list = card.querySelector(".rc-ledger-list");
  for (const f of findings) {
    const li = document.createElement("li");
    li.textContent = f;
    list.appendChild(li);
  }
  const count = card.querySelector(".rc-ledger-count");
  if (count) count.textContent = `(${total ?? list.children.length})`;
}

function toggleCard(card) {
  const collapsed = card.classList.toggle("rc-collapsed");
  const chevron = card.querySelector(".rc-chevron");
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";
}

function getOrCreateAgentCard(container, agentId, task, exclusivity) {
  let card = container.querySelector(`[data-agent="${CSS.escape(agentId)}"]`);
  if (!card) {
    card = document.createElement("div");
    card.className = "rc-agent running";
    card.dataset.agent = agentId;
    const shortTask = task.length > 80 ? task.slice(0, 80) + "…" : task;
    // Tag how this agent uses the device: 🔒 = sole control (runs one-at-a-time),
    // ∥ = shared read-only (runs in parallel). Omitted if unknown (older replays).
    const exTag =
      exclusivity === "exclusive"
        ? `<span class="rc-ex-tag" title="exclusive device control — runs one at a time">🔒</span>`
        : exclusivity === "shared"
        ? `<span class="rc-ex-tag" title="shared read-only — runs in parallel">∥</span>`
        : "";
    card.innerHTML =
      `<div class="rc-head">` +
      `<em class="rc-chevron">▾</em>` +
      `<span class="rc-agent-id">${escapeHtml(agentId)}</span>` +
      exTag +
      `<span class="rc-agent-task" title="${escapeHtml(task)}">${escapeHtml(shortTask)}</span>` +
      `<span class="rc-badge running">running</span>` +
      `</div>` +
      `<div class="rc-body"></div>`;
    card.querySelector(".rc-head").addEventListener("click", () => toggleCard(card));
    container.appendChild(card);
  }
  return card;
}

function appendToOrchestratorCard(container, text) {
  const body = getOrCreateOrchestratorCard(container);
  body.innerHTML = renderMarkdown((body.textContent || "") + text);
}

function appendToAgentCard(container, agentId, text) {
  const card = container.querySelector(`[data-agent="${CSS.escape(agentId)}"]`);
  if (!card) return;
  const body = card.querySelector(".rc-body");
  body.textContent = (body.textContent || "") + text;
}

function markAgentStatus(container, agentId, status) {
  const card = container.querySelector(`[data-agent="${CSS.escape(agentId)}"]`);
  if (!card) return;
  card.className = `rc-agent ${status}`;
  const badge = card.querySelector(".rc-badge");
  // Friendlier badge text for the device-lease wait state.
  const LABELS = { waiting: "⏳ device", running: "running", complete: "complete", error: "error" };
  if (badge) { badge.className = `rc-badge ${status}`; badge.textContent = LABELS[status] || status; }
  // Auto-collapse completed agents to keep the panel tidy; leave errors open.
  if (status === "complete" && !card.classList.contains("rc-collapsed")) {
    toggleCard(card);
  }
}

function addAgentToolLine(container, agentId, toolName) {
  const card = container.querySelector(`[data-agent="${CSS.escape(agentId)}"]`);
  if (!card) return;
  const body = card.querySelector(".rc-body");
  const line = document.createElement("div");
  line.className = "rc-tool";
  line.textContent = `🔧 ${toolName}`;
  body.appendChild(line);
}

function showResearchSummary(session, summary, keyFindings, reason) {
  const container = session.container;
  // Replays re-send research_complete; don't stack duplicate summary cards.
  if (container.querySelector(".rc-summary")) return;
  const card = document.createElement("div");
  card.className = "rc-summary";
  const label = reason === "limit_reached" ? "partial summary" : "research complete";
  let findingsHtml = "";
  if (keyFindings && keyFindings.length) {
    const items = keyFindings.map((f) => `<li>${escapeHtml(f)}</li>`).join("");
    findingsHtml = `<ul>${items}</ul>`;
  }
  card.innerHTML =
    `<div class="rc-head">` +
    `<span>⊡ ${escapeHtml(label)}</span>` +
    `<button class="rc-save-btn" title="Save as artifact">save artifact</button>` +
    `</div>` +
    `<div class="rc-body">${renderMarkdown(summary || "")}${findingsHtml}</div>`;
  card.querySelector(".rc-save-btn").onclick = () =>
    saveResearchArtifact(summary, keyFindings);
  container.appendChild(card);

  // Build the prior context string passed to a follow-up session.
  const priorContext = [
    `## Prior research findings\n${summary || ""}`,
    keyFindings && keyFindings.length
      ? `\n### Key findings\n${keyFindings.map((f) => `- ${f}`).join("\n")}`
      : "",
  ].join("");

  // Follow-up input — lets the user continue research with context from this session.
  const followUp = document.createElement("div");
  followUp.className = "rc-followup";
  followUp.innerHTML =
    `<input class="rc-followup-input" type="text" placeholder="follow-up objective…" />` +
    `<button class="rc-followup-btn">go</button>`;
  const input = followUp.querySelector(".rc-followup-input");
  const btn = followUp.querySelector(".rc-followup-btn");
  const submit = () => {
    const text = input.value.trim();
    if (!text) return;
    followUp.remove();
    startResearch(text, priorContext);
  };
  btn.onclick = submit;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); submit(); }
  });
  container.appendChild(followUp);
  scrollResearchIfViewing(session);
  if (session.id === viewingSessionId) setTimeout(() => input.focus(), 50);
}

async function saveResearchArtifact(summary, keyFindings) {
  if (!ctx.token || !instanceId) return;
  const content = [
    summary,
    keyFindings && keyFindings.length
      ? "\n\n## Key Findings\n" + keyFindings.map((f) => `- ${f}`).join("\n")
      : "",
  ].join("");
  try {
    const r = await fetch("/buddy/api/artifacts", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId, name: "research-report.md", type: "report", content }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "failed");
    setStatus("artifact saved ✓");
  } catch (e) {
    setStatus(`artifact error: ${e.message}`);
  }
}

// Apply one streamed event to its session. Container-scoped so background
// sessions update correctly; status-line/mascot updates only fire for the
// session currently on screen.
function handleResearchEvent(ev, session) {
  const container = session.container;
  const viewing = session.id === viewingSessionId;
  if (ev.type === "research_start") {
    if (!container.querySelector(".rc-objline")) {
      const obj = document.createElement("div");
      obj.className = "rc-objline";
      obj.style.cssText = "font-size:10px;color:var(--muted);padding:6px 10px 2px;";
      obj.textContent = `objective: ${ev.objective || ""}`;
      container.appendChild(obj);
    }
  } else if (ev.type === "methodology_selected") {
    if (!container.querySelector(".rc-methline")) {
      const tag = document.createElement("div");
      tag.className = "rc-methline";
      tag.style.cssText = "font-size:10px;color:var(--muted);padding:2px 10px 4px;";
      tag.textContent = `methodology: ${ev.name}`;
      container.appendChild(tag);
    }
  } else if (ev.type === "orchestrator_text") {
    appendToOrchestratorCard(container, ev.text || "");
  } else if (ev.type === "orchestrator_tool") {
    // Orchestrator calling spawn_subagent — preview in orchestrator card.
    const body = getOrCreateOrchestratorCard(container);
    // record_findings has no sub-agent of its own — note it inline; the facts
    // land in the ledger card via the findings_recorded event below.
    const note = ev.name === "record_findings"
      ? `\n[recording ${ev.input?.findings?.length || 0} finding(s)…]`
      : `\n[spawning ${ev.input?.agent_id || ev.name}…]`;
    body.textContent = (body.textContent || "").trimEnd() + note;
  } else if (ev.type === "findings_recorded") {
    addLedgerFindings(container, ev.findings, ev.total);
  } else if (ev.type === "subagent_start") {
    getOrCreateAgentCard(container, ev.agentId, ev.task || "", ev.exclusivity);
    if (viewing) { setStatus(`⊚ ${ev.agentId}…`); setMode("work"); }
  } else if (ev.type === "subagent_status") {
    // Device-lease transitions: waiting_for_device ⇒ queued behind another
    // agent that holds the foreground; running ⇒ now has the device.
    if (ev.status === "waiting_for_device") markAgentStatus(container, ev.agentId, "waiting");
    else if (ev.status === "running") markAgentStatus(container, ev.agentId, "running");
  } else if (ev.type === "subagent_text") {
    appendToAgentCard(container, ev.agentId, ev.text || "");
  } else if (ev.type === "subagent_tool") {
    addAgentToolLine(container, ev.agentId, ev.name || "");
  } else if (ev.type === "usage") {
    session.usage = ev.usage;
    updateResearchTokensHeader(session);
    return; // no scroll/DOM change
  } else if (ev.type === "subagent_complete") {
    markAgentStatus(container, ev.agentId, "complete");
  } else if (ev.type === "subagent_error") {
    markAgentStatus(container, ev.agentId, "error");
  } else if (ev.type === "research_complete") {
    session.status = ev.reason === "limit_reached" ? "partial" : "complete";
    session.summary = ev.summary;
    session.keyFindings = ev.keyFindings || [];
    showResearchSummary(session, ev.summary, ev.keyFindings, ev.reason);
    if (viewing) {
      els.researchStopBtn.classList.add("hidden");
      setStatus("research complete");
      setMode("happy");
      setTimeout(() => mode === "happy" && setMode("idle"), 1500);
    }
  } else if (ev.type === "error") {
    session.status = "error";
    const errLine = document.createElement("div");
    errLine.className = "rc-error";
    errLine.textContent = `⚠ ${ev.message}`;
    container.appendChild(errLine);
    if (viewing) { els.researchStopBtn.classList.add("hidden"); setStatus("research error"); setMode("idle"); }
  } else if (ev.type === "done") {
    if (session.status === "running") session.status = "complete";
    if (viewing) els.researchStopBtn.classList.add("hidden");
  }
  scrollResearchIfViewing(session);
}

// Attach to a session's server-side event stream: replays everything that has
// happened, then streams live updates. Safe to call again after a drop — the
// container is rebuilt from the replay.
async function subscribeResearch(session) {
  if (session.streaming || !instanceId || !ctx.token) return;
  session.streaming = true;
  // Rebuild from scratch so a reconnect's replay doesn't stack onto stale cards.
  session.container.replaceChildren();
  if (session.id === viewingSessionId) {
    els.researchStopBtn.classList.toggle("hidden", session.status !== "running");
  }
  try {
    const res = await fetch(
      `/buddy/api/research/${session.id}/stream?instanceId=${encodeURIComponent(instanceId)}`,
      { headers: { Authorization: `Bearer ${ctx.token}` } }
    );
    if (!res.ok || !res.body) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (session.deleted) { reader.cancel().catch(() => {}); break; }
      buf += decoder.decode(value, { stream: true });
      const chunks = buf.split("\n\n");
      buf = chunks.pop();
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        let ev;
        try { ev = JSON.parse(payload); } catch { continue; }
        handleResearchEvent(ev, session);
      }
    }
    // Stream closed cleanly. If the run has reached a terminal state, mark the
    // session loaded so we don't re-fetch on the next open.
    if (session.status !== "running") session.loaded = true;
  } catch (e) {
    // Network/stream error. The run may still be alive server-side; leave the
    // session un-loaded so opening it again retries.
    if (session.id === viewingSessionId) setStatus(`stream error: ${e.message}`);
  } finally {
    session.streaming = false;
  }
}

async function startResearch(objective, priorSummary) {
  if (!instanceId) { addError("Open buddy from a device page."); return; }
  closeResearchModal();
  setMode("work");
  setStatus("⊚ launching research…");

  try {
    const body = { instanceId, objective: objective.trim() };
    if (priorSummary) body.priorSummary = priorSummary;
    const res = await fetch("/buddy/api/research", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const id = data.sessionId;
    const container = document.createElement("div");
    container.className = "rc-session-root";
    researchSessions.set(id, {
      id,
      objective: objective.trim(),
      startedAt: Date.now(),
      status: "running",
      container,
      summary: null,
      keyFindings: [],
      usage: null,
      streaming: false,
      loaded: false,
    });
    // openResearchSession subscribes (the session isn't loaded yet).
    openResearchSession(id);
    showPanel("research");
  } catch (e) {
    addError(`research error: ${e.message}`);
    setStatus("research stopped");
    setMode("idle");
  }
}

async function stopResearch() {
  const session = researchSessions.get(viewingSessionId);
  if (!session) return;
  els.researchStopBtn.classList.add("hidden");
  setStatus("stopping…");
  try {
    await fetch("/buddy/api/research/stop", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: session.id, instanceId }),
    });
  } catch { /* best-effort; the stream will reflect the final state */ }
  setStatus("research stopped");
  setMode("idle");
}

// ---- Wire up ---------------------------------------------------------------
els.settingsBtn.onclick = () => els.settings.classList.toggle("hidden");
els.researchBtn.onclick = async () => {
  await loadResearchList(); // pick up sessions started elsewhere / before reload
  if (researchSessions.size > 0) {
    renderResearchList();
    showPanel("research-list");
  } else {
    openResearchModal();
  }
};
els.researchNewBtn.onclick = openResearchModal;
els.researchCancelBtn.onclick = closeResearchModal;
els.researchStartBtn.onclick = () => {
  const obj = els.researchInput.value.trim();
  if (obj) startResearch(obj);
};
els.researchInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    const obj = els.researchInput.value.trim();
    if (obj) startResearch(obj);
  }
});
els.researchStopBtn.onclick = stopResearch;
els.researchBackBtn.onclick = () => {
  renderResearchList();
  showPanel("research-list");
};
els.logBtn.onclick = () => {
  const open = !els.log.classList.contains("hidden");
  showPanel(open ? null : "log");
};
els.artifactsBtn.onclick = async () => {
  const open = !els.artifacts.classList.contains("hidden");
  if (open) { showPanel(null); return; }
  els.artifactViewer.classList.add("hidden");
  await loadArtifacts();
  showPanel("artifacts");
};
els.artifactViewerClose.onclick = () => els.artifactViewer.classList.add("hidden");
els.historyBtn.onclick = async () => {
  const open = !els.history.classList.contains("hidden");
  if (open) { showPanel(null); return; }
  await loadHistory();
  showPanel("history");
};
els.newChatBtn.onclick = newChat;
els.hudBtn.onclick = () => els.hud.classList.toggle("hidden");
els.hintBtn.onclick = () => setHints(!hintsOn);
els.hintsToggle.onchange = () => setHints(els.hintsToggle.checked);
els.save.onclick = saveSettings;
els.buddy.onchange = () => setMascot(els.buddy.value); // live preview before saving
els.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = els.input.value;
  els.input.value = "";
  sendMessage(text);
});

watchTheme();
setHints(hintsOn); // initialize the hint toggle button state
setMode("idle");
entrance();
fetchPet();
setInterval(fetchPet, 20000); // refresh XP (console heartbeat may have bumped it)
loadKeyState().finally(autoFocus);
// Pick up research sessions started before this load or on another device so
// the research button reflects them (and running ones can be reattached).
loadResearchList();
// Offer a contextual hint for the tab you're already on (after the entrance).
setTimeout(() => onContext(readParentTab()), 1900);
// Initial focus + refocus whenever the panel/iframe regains focus.
autoFocus();
window.addEventListener("load", () => setTimeout(autoFocus, 60));
window.addEventListener("focus", autoFocus);
