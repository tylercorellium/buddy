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
  campaignsBtn: $("#campaigns-btn"),
  campaign: $("#campaign"),
  campaignTitle: $("#campaign-title"),
  campaignBackBtn: $("#campaign-back-btn"),
  campaignBody: $("#campaign-body"),
  campaignList: $("#campaign-list"),
  campaignListBody: $("#campaign-list-body"),
  campaignNewBtn: $("#campaign-new-btn"),
  campaignModal: $("#campaign-modal"),
  campaignObjective: $("#campaign-objective"),
  campaignToken: $("#campaign-token"),
  campaignTokenState: $("#campaign-token-state"),
  campaignCreateBtn: $("#campaign-create"),
  campaignModalCancelBtn: $("#campaign-modal-cancel"),
  campaignModalNote: $("#campaign-modal-note"),
  taskModal: $("#task-modal"),
  taskModalTitle: $("#task-modal-title"),
  taskKey: $("#task-key"),
  taskTitle: $("#task-title"),
  taskInstructions: $("#task-instructions"),
  taskDependencies: $("#task-dependencies"),
  taskTools: $("#task-tools"),
  taskResources: $("#task-resources"),
  taskPriority: $("#task-priority"),
  taskMaxAttempts: $("#task-max-attempts"),
  taskSaveBtn: $("#task-save"),
  taskModalCancelBtn: $("#task-modal-cancel"),
  taskModalNote: $("#task-modal-note"),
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
// Only one main panel can be visible at once.
function showPanel(which) {
  els.log.classList.toggle("hidden", which !== "log");
  els.history.classList.toggle("hidden", which !== "history");
  els.artifacts.classList.toggle("hidden", which !== "artifacts");
  els.campaign.classList.toggle("hidden", which !== "campaign");
  els.campaignList.classList.toggle("hidden", which !== "campaign-list");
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

// ---- Campaigns -------------------------------------------------------------
// Campaign state is authoritative on the server. SSE only tells us when to
// rehydrate, which also makes reload/reconnect behavior deterministic.
const campaigns = new Map();
let viewingCampaignId = null;
let campaignStreamAbort = null;
let campaignRefreshTimer = null;
let editingTaskId = null;

const REVIEW_STATUSES = new Set(["awaiting_approval"]);
const TERMINAL_CAMPAIGN_STATUSES = new Set(["completed", "failed", "rejected", "cancelled"]);
const TASK_TERMINAL = new Set(["succeeded", "failed", "rejected", "cancelled"]);

function campaignStatusClass(status) {
  return String(status || "unknown").replace(/[^a-z0-9_-]/gi, "-");
}

function campaignRequest(path, options = {}) {
  const headers = { Authorization: `Bearer ${ctx.token}`, ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  return fetch(`/buddy/api${path}`, { ...options, headers });
}

async function campaignJson(path, options = {}) {
  const res = await campaignRequest(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `HTTP ${res.status}`);
    error.status = res.status;
    error.details = data;
    throw error;
  }
  return data;
}

function campaignTasks(campaign) {
  return Array.isArray(campaign.tasks) ? campaign.tasks : [];
}

function campaignCheckpoints(campaign) {
  return Array.isArray(campaign.checkpoints) ? campaign.checkpoints : [];
}

function taskDependencies(task) {
  const deps = task.dependencies || task.dependsOn || task.depends_on || [];
  return deps.map((d) => typeof d === "string" ? d : d.taskKey || d.key || d.id).filter(Boolean);
}

function taskResources(task) {
  return Array.isArray(task.resources) ? task.resources : [];
}

function taskResult(task) {
  if (task.result) return task.result;
  if (Array.isArray(task.results)) return task.results.at(-1) || null;
  return null;
}

function campaignCounts(campaign) {
  const tasks = campaignTasks(campaign);
  const counts = { ready: 0, running: 0, blocked: 0, succeeded: 0, failed: 0, pending: 0 };
  for (const task of tasks) {
    if (task.status === "running") counts.running++;
    else if (task.status === "succeeded") counts.succeeded++;
    else if (task.status === "failed") counts.failed++;
    else if (task.status === "ready") counts.ready++;
    else if (["pending", "draft"].includes(task.status)) {
      counts.pending++;
      if (task.blockedReason || taskDependencies(task).length) counts.blocked++;
      else counts.ready++;
    }
  }
  return { ...counts, total: tasks.length };
}

async function loadCampaigns() {
  if (!instanceId || !ctx.token) return [];
  const data = await campaignJson(`/campaigns?instanceId=${encodeURIComponent(instanceId)}`);
  const list = Array.isArray(data) ? data : data.campaigns || [];
  for (const campaign of list) {
    const prior = campaigns.get(campaign.id) || {};
    campaigns.set(campaign.id, { ...prior, ...campaign });
  }
  return list;
}

async function loadCampaign(id) {
  const campaign = await campaignJson(`/campaigns/${encodeURIComponent(id)}?instanceId=${encodeURIComponent(instanceId)}`);
  campaigns.set(id, campaign);
  return campaign;
}

function formatCampaignCounts(campaign) {
  const c = campaign.counts || campaignCounts(campaign);
  const parts = [];
  if (c.ready) parts.push(`${c.ready} ready`);
  if (c.running) parts.push(`${c.running} running`);
  if (c.blocked) parts.push(`${c.blocked} blocked`);
  if (c.succeeded) parts.push(`${c.succeeded} done`);
  if (c.failed) parts.push(`${c.failed} failed`);
  return parts.join(" · ") || `${c.total || 0} tasks`;
}

function renderCampaignList() {
  const list = [...campaigns.values()].sort((a, b) =>
    (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  els.campaignListBody.replaceChildren();
  if (!list.length) {
    els.campaignListBody.innerHTML = '<div class="history-empty">no campaigns yet — create an objective to plan a task graph</div>';
    return;
  }
  for (const campaign of list) {
    const item = document.createElement("button");
    item.className = "campaign-list-item";
    const checkpoint = campaign.latestCheckpointAt || campaign.lastCheckpointAt;
    item.innerHTML =
      `<span class="campaign-state-dot ${campaignStatusClass(campaign.status)}"></span>` +
      `<span class="campaign-list-main">` +
      `<span class="campaign-list-objective">${escapeHtml(campaign.objective || "(untitled campaign)")}</span>` +
      `<span class="campaign-list-meta"><b>${escapeHtml(campaign.status || "unknown")}</b> · ${escapeHtml(formatCampaignCounts(campaign))}${checkpoint ? ` · checkpoint ${escapeHtml(relativeTime(checkpoint))}` : ""}</span>` +
      `</span><span class="campaign-list-chevron">›</span>`;
    item.onclick = () => openCampaign(campaign.id);
    els.campaignListBody.appendChild(item);
  }
}

async function openCampaign(id) {
  viewingCampaignId = id;
  if (campaignStreamAbort) campaignStreamAbort.abort();
  campaignStreamAbort = null;
  showPanel("campaign");
  els.campaignBody.innerHTML = '<div class="campaign-loading">loading campaign…</div>';
  try {
    const campaign = await loadCampaign(id);
    renderCampaign(campaign);
    subscribeCampaign(id);
  } catch (error) {
    els.campaignBody.innerHTML = `<div class="campaign-error">⚠ ${escapeHtml(error.message)}</div>`;
  }
}

function renderCampaign(campaign) {
  if (!campaign || campaign.id !== viewingCampaignId) return;
  const short = campaign.objective?.length > 32 ? campaign.objective.slice(0, 32) + "…" : campaign.objective;
  els.campaignTitle.textContent = short || "campaign";
  els.campaignBody.replaceChildren();

  const overview = document.createElement("section");
  overview.className = "campaign-overview";
  const counts = campaign.counts || campaignCounts(campaign);
  overview.innerHTML =
    `<div class="campaign-overview-head"><span class="campaign-badge ${campaignStatusClass(campaign.status)}">${escapeHtml(campaign.status || "unknown")}</span><span class="campaign-revision">rev ${Number(campaign.revision || 0)}</span></div>` +
    `<div class="campaign-objective">${escapeHtml(campaign.objective || "")}</div>` +
    `<div class="campaign-counts">` +
    `<span><b>${counts.ready || 0}</b> ready</span><span><b>${counts.running || 0}</b> running</span>` +
    `<span><b>${counts.blocked || 0}</b> blocked</span><span><b>${counts.succeeded || 0}</b> done</span>` +
    `</div><div class="campaign-actions"></div>`;
  els.campaignBody.appendChild(overview);
  renderCampaignActions(campaign, overview.querySelector(".campaign-actions"));

  const errors = campaign.validationErrors || campaign.validation?.errors || [];
  if (errors.length || campaign.planningError || campaign.error) {
    const validation = document.createElement("section");
    validation.className = "campaign-validation";
    const messages = [campaign.planningError, campaign.error, ...errors.map((e) => typeof e === "string" ? e : e.message)].filter(Boolean);
    validation.innerHTML = `<strong>graph needs attention</strong>${messages.map((e) => `<div>⚠ ${escapeHtml(e)}</div>`).join("")}`;
    els.campaignBody.appendChild(validation);
  }

  if (["running", "checkpointing"].includes(campaign.status)) renderSchedulerStrip(campaign);

  const taskSection = document.createElement("section");
  taskSection.className = "campaign-section";
  taskSection.innerHTML = `<div class="campaign-section-head"><span>task graph</span><button class="task-add-btn ${REVIEW_STATUSES.has(campaign.status) ? "" : "hidden"}">+ task</button></div><div class="campaign-task-list"></div>`;
  taskSection.querySelector(".task-add-btn").onclick = () => openTaskModal(campaign);
  els.campaignBody.appendChild(taskSection);
  renderTaskGraph(campaign, taskSection.querySelector(".campaign-task-list"));

  renderCheckpointTimeline(campaign);

  if (campaign.summary || campaign.keyFindings?.length) {
    const summary = document.createElement("section");
    summary.className = "campaign-summary";
    summary.innerHTML = `<div class="campaign-section-head">campaign summary</div><div class="campaign-summary-body">${renderMarkdown(campaign.summary || "")}${(campaign.keyFindings || []).map((f) => `<div class="campaign-finding">• ${escapeHtml(f)}</div>`).join("")}</div>`;
    els.campaignBody.appendChild(summary);
  }
}

function actionButton(label, className, handler, title = "") {
  const button = document.createElement("button");
  button.textContent = label;
  button.className = className;
  button.title = title;
  button.onclick = handler;
  return button;
}

function renderCampaignActions(campaign, container) {
  container.append(actionButton("export JSON", "campaign-action secondary", (event) => exportCampaign(campaign, event.currentTarget), "Download a credential-free campaign review file"));
  if (REVIEW_STATUSES.has(campaign.status)) {
    container.append(
      actionButton("edit objective", "campaign-action secondary", () => editCampaignObjective(campaign)),
      actionButton("approve graph", "campaign-action primary", () => campaignTransition(campaign, "approve"), "Release all valid tasks to the scheduler"),
      actionButton("reject", "campaign-action danger", () => campaignTransition(campaign, "reject"))
    );
  }
  if (![...TERMINAL_CAMPAIGN_STATUSES, "planning"].includes(campaign.status)) {
    container.append(actionButton("cancel campaign", "campaign-action danger", () => campaignTransition(campaign, "cancel")));
  } else if (campaign.status === "planning") {
    container.append(actionButton("cancel planning", "campaign-action danger", () => campaignTransition(campaign, "cancel")));
  }
}

async function exportCampaign(campaign, button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "exporting…";
  try {
    const res = await campaignRequest(`/campaigns/${encodeURIComponent(campaign.id)}/export?instanceId=${encodeURIComponent(instanceId)}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || `buddy-campaign-${campaign.id}.json`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("campaign exported — attach the JSON file for review");
  } catch (error) {
    setStatus(`export failed: ${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function campaignTransition(campaign, action) {
  const hasWork = campaignTasks(campaign).some((t) => t.attemptCount || TASK_TERMINAL.has(t.status));
  const promptText = action === "approve"
    ? "Approve this graph and release all tasks to the scheduler?"
    : `${action === "reject" ? "Reject" : "Cancel"} this campaign${hasWork ? "? Existing results will be retained." : "?"}`;
  if (!confirm(promptText)) return;
  try {
    const updated = await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/${action}`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision }),
    });
    campaigns.set(campaign.id, updated.campaign || updated);
    await refreshViewedCampaign();
  } catch (error) {
    setStatus(`${action} failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  }
}

async function editCampaignObjective(campaign) {
  const objective = prompt("Campaign objective", campaign.objective || "");
  if (objective == null || !objective.trim() || objective.trim() === campaign.objective) return;
  if (!confirm("Changing the objective will re-plan the draft graph. Continue?")) return;
  try {
    await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ instanceId, revision: campaign.revision, objective: objective.trim() }),
    });
    await refreshViewedCampaign();
  } catch (error) {
    setStatus(`objective update failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  }
}

function renderSchedulerStrip(campaign) {
  const strip = document.createElement("section");
  strip.className = "scheduler-strip";
  const tasks = campaignTasks(campaign);
  const ready = tasks.filter((t) => t.status === "ready" || (t.status === "pending" && !t.blockedReason));
  const running = tasks.filter((t) => t.status === "running");
  const blocked = tasks.filter((t) => t.blockedReason);
  const leases = campaign.resourceLeases || campaign.leases || running.flatMap((t) =>
    taskResources(t).map((r) => ({ ...r, taskKey: t.key || t.taskKey })));
  strip.innerHTML =
    `<div class="scheduler-label">scheduler</div>` +
    `<div class="scheduler-line"><span>queue</span><b>${ready.length}</b>${ready.length ? ` · ${escapeHtml(ready.map((t) => t.key || t.taskKey).join(", "))}` : ""}</div>` +
    `<div class="scheduler-line"><span>active</span><b>${running.length}</b>${running.length ? ` · ${escapeHtml(running.map((t) => t.key || t.taskKey).join(", "))}` : ""}</div>` +
    `<div class="scheduler-leases">${leases.length ? leases.map((r) => `<span title="${escapeHtml(r.taskKey || "")}">${r.mode === "exclusive" ? "🔒" : "∥"} ${escapeHtml(r.key || r.resourceKey || "resource")}</span>`).join("") : "<span>no active leases</span>"}</div>` +
    `${blocked.length ? `<div class="scheduler-blocked">${blocked.map((t) => `${escapeHtml(t.key || t.taskKey)}: ${escapeHtml(t.blockedReason)}`).join(" · ")}</div>` : ""}` +
    `${campaign.status === "checkpointing" ? '<div class="scheduler-checkpoint">⊚ orchestrator checkpoint in progress</div>' : ""}`;
  els.campaignBody.appendChild(strip);
}

function topologicalTasks(tasks) {
  const byKey = new Map(tasks.map((t) => [t.key || t.taskKey || t.id, t]));
  const depth = new Map();
  const visit = (task, trail = new Set()) => {
    const key = task.key || task.taskKey || task.id;
    if (depth.has(key)) return depth.get(key);
    if (trail.has(key)) return 0;
    trail.add(key);
    const value = taskDependencies(task).reduce((max, dep) =>
      Math.max(max, byKey.has(dep) ? visit(byKey.get(dep), trail) + 1 : 0), 0);
    trail.delete(key);
    depth.set(key, value);
    return value;
  };
  tasks.forEach((t) => visit(t));
  return [...tasks].sort((a, b) =>
    (depth.get(a.key || a.taskKey || a.id) - depth.get(b.key || b.taskKey || b.id)) ||
    ((b.priority || 0) - (a.priority || 0)));
}

function renderTaskGraph(campaign, container) {
  const tasks = topologicalTasks(campaignTasks(campaign));
  if (!tasks.length) {
    container.innerHTML = '<div class="campaign-empty">planning has not produced tasks yet</div>';
    return;
  }
  let lastDepth = null;
  const depthFor = new Map();
  const taskMap = new Map(tasks.map((t) => [t.key || t.taskKey || t.id, t]));
  const getDepth = (task, trail = new Set()) => {
    const key = task.key || task.taskKey || task.id;
    if (depthFor.has(key)) return depthFor.get(key);
    if (trail.has(key)) return 0;
    trail.add(key);
    const d = taskDependencies(task).reduce((m, k) => Math.max(m, taskMap.has(k) ? getDepth(taskMap.get(k), trail) + 1 : 0), 0);
    trail.delete(key); depthFor.set(key, d); return d;
  };
  tasks.forEach((t) => getDepth(t));
  for (const task of tasks) {
    const depth = depthFor.get(task.key || task.taskKey || task.id);
    if (depth !== lastDepth) {
      const lane = document.createElement("div");
      lane.className = "task-stage-label";
      lane.textContent = `stage ${depth + 1}`;
      container.appendChild(lane);
      lastDepth = depth;
    }
    container.appendChild(renderTaskCard(campaign, task));
  }
}

function renderTaskCard(campaign, task) {
  const card = document.createElement("article");
  card.className = `campaign-task ${campaignStatusClass(task.status)}`;
  const key = task.key || task.taskKey || task.id;
  const deps = taskDependencies(task);
  const resources = taskResources(task);
  const result = taskResult(task);
  const findings = result?.findings || [];
  const artifacts = result?.artifacts || result?.artifactRefs || [];
  const attempts = task.attemptCount ?? task.attempts?.length ?? 0;
  const maxAttempts = task.maxAttempts ?? task.max_attempts ?? 1;
  card.innerHTML =
    `<div class="task-card-head"><span class="task-key">${escapeHtml(key)}</span><span class="task-status ${campaignStatusClass(task.status)}">${escapeHtml(task.status || "draft")}</span></div>` +
    `<div class="task-card-title">${escapeHtml(task.title || key)}</div>` +
    `<div class="task-card-instructions">${escapeHtml(task.instructions || task.description || "")}</div>` +
    `${deps.length ? `<div class="task-row"><span>after</span><div class="task-chips">${deps.map((d) => `<span>${escapeHtml(d)}</span>`).join("")}</div></div>` : ""}` +
    `${(task.allowedTools || task.allowed_tools || []).length ? `<div class="task-row"><span>tools</span><div class="task-chips tools">${(task.allowedTools || task.allowed_tools).map((d) => `<span>${escapeHtml(d)}</span>`).join("")}</div></div>` : ""}` +
    `${resources.length ? `<div class="task-row"><span>resources</span><div class="task-chips">${resources.map((r) => `<span>${r.mode === "exclusive" ? "🔒" : "∥"} ${escapeHtml(r.key || r.resourceKey || "")}</span>`).join("")}</div></div>` : ""}` +
    `<div class="task-attempts">attempt ${attempts}/${maxAttempts}${task.error ? ` · <b>${escapeHtml(task.error)}</b>` : ""}${task.blockedReason ? ` · waiting: ${escapeHtml(task.blockedReason)}` : ""}</div>` +
    `${result ? `<details class="task-result" open><summary>structured result</summary><div class="task-result-summary">${renderMarkdown(result.summary || "")}</div>${findings.map((f) => `<div class="campaign-finding">• ${escapeHtml(typeof f === "string" ? f : f.text || JSON.stringify(f))}</div>`).join("")}${artifacts.map((a) => `<div class="task-artifact">⊞ ${escapeHtml(typeof a === "string" ? a : a.name || a.id || "artifact")}</div>`).join("")}</details>` : ""}` +
    `<div class="task-actions"></div>`;
  const actions = card.querySelector(".task-actions");
  if (REVIEW_STATUSES.has(campaign.status) && !["rejected", "cancelled"].includes(task.status)) {
    actions.append(
      actionButton("edit", "task-action", () => openTaskModal(campaign, task)),
      actionButton("reject", "task-action danger", () => taskTransition(campaign, task, "reject"))
    );
  }
  if (["pending", "ready", "running"].includes(task.status)) {
    actions.append(actionButton("cancel", "task-action danger", () => taskTransition(campaign, task, "cancel")));
  }
  return card;
}

function renderCheckpointTimeline(campaign) {
  const checkpoints = campaignCheckpoints(campaign);
  if (!checkpoints.length && !["running", "checkpointing", "completed", "failed"].includes(campaign.status)) return;
  const section = document.createElement("section");
  section.className = "campaign-section checkpoint-section";
  const progress = campaign.completionsSinceCheckpoint ?? campaign.checkpointProgress;
  const threshold = campaign.checkpointThreshold;
  section.innerHTML = `<div class="campaign-section-head"><span>checkpoints</span>${threshold ? `<small>${progress || 0}/${threshold} completions</small>` : ""}</div><div class="checkpoint-list"></div>`;
  const list = section.querySelector(".checkpoint-list");
  if (!checkpoints.length) list.innerHTML = '<div class="campaign-empty">no checkpoints yet</div>';
  for (const checkpoint of [...checkpoints].sort((a, b) => (b.sequence || 0) - (a.sequence || 0))) {
    const row = document.createElement("details");
    row.className = `checkpoint ${campaignStatusClass(checkpoint.status)}`;
    const stats = checkpoint.inputStats || checkpoint.bounds || {};
    const mutations = checkpoint.mutations || checkpoint.output?.mutations || [];
    row.innerHTML =
      `<summary><b>#${checkpoint.sequence || "?"}</b> ${escapeHtml(checkpoint.reason || checkpoint.trigger || "checkpoint")} <span>${escapeHtml(checkpoint.status || "complete")}</span></summary>` +
      `<div class="checkpoint-body">` +
      `<div>revision ${checkpoint.graphRevision ?? checkpoint.revision ?? "?"} · ${stats.taskCount ?? "?"} tasks · ${stats.resultCount ?? "?"} results${stats.truncated ? " · bounded/truncated" : ""}</div>` +
      `${checkpoint.summary ? `<p>${escapeHtml(checkpoint.summary)}</p>` : ""}` +
      `${checkpoint.error ? `<p class="campaign-error">${escapeHtml(checkpoint.error)}</p>` : ""}` +
      `${mutations.length ? `<div>${mutations.map((m) => `<span class="checkpoint-mutation">${escapeHtml(typeof m === "string" ? m : m.type || m.action || JSON.stringify(m))}</span>`).join("")}</div>` : ""}` +
      `</div>`;
    list.appendChild(row);
  }
  els.campaignBody.appendChild(section);
}

function openTaskModal(campaign, task = null) {
  editingTaskId = task?.id || null;
  els.taskModalTitle.textContent = task ? "edit campaign task" : "add campaign task";
  els.taskKey.value = task?.key || task?.taskKey || "";
  els.taskKey.disabled = !!task;
  els.taskTitle.value = task?.title || "";
  els.taskInstructions.value = task?.instructions || task?.description || "";
  els.taskDependencies.value = task ? taskDependencies(task).join(", ") : "";
  els.taskTools.value = (task?.allowedTools || task?.allowed_tools || []).join(", ");
  els.taskResources.value = task ? taskResources(task).map((r) => `${r.key || r.resourceKey}:${r.mode || "shared"}`).join("\n") : `device:${instanceId}:shared`;
  els.taskPriority.value = task?.priority ?? 0;
  els.taskMaxAttempts.value = task?.maxAttempts ?? task?.max_attempts ?? 2;
  els.taskModalNote.textContent = "";
  els.taskModal.classList.remove("hidden");
  setTimeout(() => (task ? els.taskTitle : els.taskKey).focus(), 50);
}

function parseCsv(value) {
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}

function parseResources(value) {
  return value.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = line.match(/^(.*):(shared|exclusive)$/);
    if (!match) throw new Error(`Resource must end in :shared or :exclusive: ${line}`);
    return { key: match[1], mode: match[2] };
  });
}

async function saveTask() {
  const campaign = campaigns.get(viewingCampaignId);
  if (!campaign) return;
  let body;
  try {
    body = {
      instanceId,
      revision: campaign.revision,
      key: els.taskKey.value.trim(),
      title: els.taskTitle.value.trim(),
      instructions: els.taskInstructions.value.trim(),
      dependencies: parseCsv(els.taskDependencies.value),
      allowedTools: parseCsv(els.taskTools.value),
      resources: parseResources(els.taskResources.value),
      priority: Number(els.taskPriority.value) || 0,
      maxAttempts: Number(els.taskMaxAttempts.value) || 1,
    };
    if (!body.key || !body.title || !body.instructions) throw new Error("Key, title, and instructions are required");
  } catch (error) {
    els.taskModalNote.textContent = `error: ${error.message}`;
    return;
  }
  els.taskModalNote.textContent = "saving…";
  try {
    const suffix = editingTaskId ? `/${encodeURIComponent(editingTaskId)}` : "";
    await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/tasks${suffix}`, {
      method: editingTaskId ? "PATCH" : "POST",
      body: JSON.stringify(body),
    });
    closeTaskModal();
    await refreshViewedCampaign();
  } catch (error) {
    els.taskModalNote.textContent = `error: ${error.message}`;
    if (error.status === 409) await refreshViewedCampaign();
  }
}

function closeTaskModal() {
  editingTaskId = null;
  els.taskModal.classList.add("hidden");
}

async function taskTransition(campaign, task, action) {
  const key = task.key || task.taskKey || task.id;
  if (!confirm(`${action === "reject" ? "Reject" : "Cancel"} task ${key}? Dependent tasks may become invalid or blocked.`)) return;
  try {
    await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/tasks/${encodeURIComponent(task.id)}/${action}`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision }),
    });
    await refreshViewedCampaign();
  } catch (error) {
    setStatus(`task ${action} failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  }
}

async function refreshViewedCampaign() {
  const id = viewingCampaignId;
  if (!id) return;
  try {
    const campaign = await loadCampaign(id);
    renderCampaign(campaign);
  } catch (error) {
    if (id === viewingCampaignId) setStatus(`campaign refresh failed: ${error.message}`);
  }
}

function scheduleCampaignRefresh() {
  clearTimeout(campaignRefreshTimer);
  campaignRefreshTimer = setTimeout(refreshViewedCampaign, 150);
}

async function subscribeCampaign(id) {
  if (!ctx.token || id !== viewingCampaignId) return;
  const controller = new AbortController();
  campaignStreamAbort = controller;
  let lastSequence = campaigns.get(id)?.lastEventSequence || 0;
  try {
    const res = await campaignRequest(`/campaigns/${encodeURIComponent(id)}/stream?instanceId=${encodeURIComponent(instanceId)}&after=${lastSequence}`, { signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop();
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        try {
          const event = JSON.parse(line.slice(5).trim());
          lastSequence = Math.max(lastSequence, event.sequence || event.seq || 0);
          scheduleCampaignRefresh();
        } catch { /* heartbeat or malformed delta */ }
      }
    }
  } catch (error) {
    if (!controller.signal.aborted && id === viewingCampaignId) {
      setStatus(`campaign stream interrupted: ${error.message}`);
      setTimeout(() => id === viewingCampaignId && subscribeCampaign(id), 1800);
    }
  } finally {
    if (campaignStreamAbort === controller) campaignStreamAbort = null;
  }
}

async function openCampaignList() {
  if (campaignStreamAbort) campaignStreamAbort.abort();
  campaignStreamAbort = null;
  viewingCampaignId = null;
  try {
    await loadCampaigns();
    renderCampaignList();
    showPanel("campaign-list");
  } catch (error) {
    setStatus(`campaigns: ${error.message}`);
  }
}

async function openCampaignModal() {
  els.campaignObjective.value = "";
  els.campaignToken.value = "";
  els.campaignModalNote.textContent = "";
  els.campaignModal.classList.remove("hidden");
  try {
    const data = await campaignJson(`/automation-credential?instanceId=${encodeURIComponent(instanceId)}`);
    els.campaignTokenState.textContent = data.isSet
      ? "A dedicated token is saved. Leave blank to keep it."
      : "Required after approval. Browser session tokens are never saved.";
  } catch { /* campaign creation will surface relevant failures */ }
  setTimeout(() => els.campaignObjective.focus(), 50);
}

async function createCampaign() {
  const objective = els.campaignObjective.value.trim();
  if (!objective) return;
  els.campaignModalNote.textContent = "creating plan…";
  els.campaignCreateBtn.disabled = true;
  try {
    const token = els.campaignToken.value.trim();
    if (token) {
      await campaignJson("/automation-credential", {
        method: "POST",
        body: JSON.stringify({ instanceId, token }),
      });
    }
    const data = await campaignJson("/campaigns", {
      method: "POST",
      body: JSON.stringify({ instanceId, objective }),
    });
    const campaign = data.campaign || data;
    const id = campaign.id || data.campaignId;
    if (!id) throw new Error("Campaign response did not include an id");
    campaigns.set(id, { ...campaign, id, objective, status: campaign.status || "planning" });
    els.campaignModal.classList.add("hidden");
    await openCampaign(id);
  } catch (error) {
    els.campaignModalNote.textContent = `error: ${error.message}`;
  } finally {
    els.campaignCreateBtn.disabled = false;
  }
}

// ---- Wire up ---------------------------------------------------------------
els.settingsBtn.onclick = () => els.settings.classList.toggle("hidden");
els.campaignsBtn.onclick = openCampaignList;
els.campaignNewBtn.onclick = openCampaignModal;
els.campaignBackBtn.onclick = openCampaignList;
els.campaignModalCancelBtn.onclick = () => els.campaignModal.classList.add("hidden");
els.campaignCreateBtn.onclick = createCampaign;
els.campaignObjective.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    createCampaign();
  }
});
els.taskModalCancelBtn.onclick = closeTaskModal;
els.taskSaveBtn.onclick = saveTask;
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
// Warm the campaign list so the campaign panel opens immediately.
loadCampaigns().catch(() => {});
// Offer a contextual hint for the tab you're already on (after the entrance).
setTimeout(() => onContext(readParentTab()), 1900);
// Initial focus + refocus whenever the panel/iframe regains focus.
autoFocus();
window.addEventListener("load", () => setTimeout(autoFocus, 60));
window.addEventListener("focus", autoFocus);
