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
  plannerModel: $("#planner-model"),
  criticModel: $("#critic-model"),
  criticFailurePolicy: $("#critic-failure-policy"),
  campaignTelemetryEnabled: $("#campaign-telemetry-enabled"),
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
  campaignModalTitle: $("#campaign-modal-title"),
  campaignObjective: $("#campaign-objective"),
  campaignTargetOutcome: $("#campaign-target-outcome"),
  campaignMode: $("#campaign-mode"),
  campaignMethodology: $("#campaign-methodology"),
  campaignResearch: $("#campaign-research"),
  campaignReferences: $("#campaign-references"),
  campaignResolveReferences: $("#campaign-resolve-references"),
  campaignSourceMaterial: $("#campaign-source-material"),
  campaignAffectedVersions: $("#campaign-affected-versions"),
  campaignFixedVersions: $("#campaign-fixed-versions"),
  campaignKnownComponent: $("#campaign-known-component"),
  campaignExistingEvidence: $("#campaign-existing-evidence"),
  campaignScopeConstraints: $("#campaign-scope-constraints"),
  campaignDisruptionAllowance: $("#campaign-disruption-allowance"),
  campaignRecoveryExpectations: $("#campaign-recovery-expectations"),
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
  taskContext: $("#task-context"),
  taskObjective: $("#task-objective"),
  taskObjectiveType: $("#task-objective-type"),
  taskStage: $("#task-stage"),
  taskInputs: $("#task-inputs"),
  taskOutputs: $("#task-outputs"),
  taskCriteria: $("#task-criteria"),
  taskStopConditions: $("#task-stop-conditions"),
  taskImpact: $("#task-impact"),
  taskImpactRationale: $("#task-impact-rationale"),
  taskRecovery: $("#task-recovery"),
  taskRecoveryPrerequisites: $("#task-recovery-prerequisites"),
  taskRecoverySteps: $("#task-recovery-steps"),
  taskRecoveryFinalizers: $("#task-recovery-finalizers"),
  taskIrreversible: $("#task-irreversible"),
  taskIrreversibleRationale: $("#task-irreversible-rationale"),
  taskRetention: $("#task-retention"),
  taskRetentionRationale: $("#task-retention-rationale"),
  taskDependencies: $("#task-dependencies"),
  taskTools: $("#task-tools"),
  taskResources: $("#task-resources"),
  taskPriority: $("#task-priority"),
  taskMaxAttempts: $("#task-max-attempts"),
  taskBudgetCalls: $("#task-budget-calls"),
  taskBudgetDuration: $("#task-budget-duration"),
  taskBudgetArtifacts: $("#task-budget-artifacts"),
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
    if (data.plannerModel) els.plannerModel.value = data.plannerModel;
    if (data.criticModel) els.criticModel.value = data.criticModel;
    if (data.criticFailurePolicy) els.criticFailurePolicy.value = data.criticFailurePolicy;
    els.campaignTelemetryEnabled.checked = data.campaignTelemetryEnabled === true;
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
    plannerModel: els.plannerModel.value,
    criticModel: els.criticModel.value,
    criticFailurePolicy: els.criticFailurePolicy.value,
    campaignTelemetryEnabled: els.campaignTelemetryEnabled.checked,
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
let editingCampaignId = null;
let campaignActionError = "";

const INTAKE_EDIT_STATUSES = new Set(["awaiting_approval", "needs_input", "unsupported"]);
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
  const counts = {
    ready: 0, running: 0, blocked: 0, pending: 0, finished: 0,
    satisfied: 0, inconclusive: 0, outcomeBlocked: 0, outcomeFailed: 0,
    legacyUnknown: 0, executionFailed: 0,
  };
  for (const task of tasks) {
    if (task.status === "running") counts.running++;
    else if (task.status === "succeeded") counts.finished++;
    else if (task.status === "failed") counts.executionFailed++;
    else if (task.status === "ready") counts.ready++;
    else if (["pending", "draft"].includes(task.status)) {
      counts.pending++;
      if (task.blockedReason || taskDependencies(task).length) counts.blocked++;
      else counts.ready++;
    }
    const outcome = taskResult(task)?.outcome;
    if (outcome === "satisfied") counts.satisfied++;
    else if (outcome === "inconclusive") counts.inconclusive++;
    else if (outcome === "blocked") counts.outcomeBlocked++;
    else if (outcome === "failed") counts.outcomeFailed++;
    else if (outcome === "legacy_unknown") counts.legacyUnknown++;
  }
  return { ...counts, total: tasks.length };
}

function campaignModeLabel(mode) {
  return ({ real: "real target", synthetic: "synthetic exercise", unspecified: "mode undecided" })[mode] || "mode undecided";
}

function targetOutcomeLabel(outcome) {
  return outcome ? String(outcome).replaceAll("_", " ") : "outcome undecided";
}

function isReadyReview(campaign) {
  return campaign.status === "awaiting_approval" && campaign.disposition === "ready";
}

function campaignReview(campaign) {
  return campaign.approvalReview || {
    canApprove: isReadyReview(campaign),
    blockingReasons: [],
    credentialReadiness: {},
    currentStage: null,
    impactCeiling: "destructive",
    releasableTaskKeys: campaignTasks(campaign).map((task) => task.key || task.taskKey),
    maximumPlannedImpact: "unknown",
    elevatedTasks: [],
  };
}

function setCampaignActionError(message = "") {
  campaignActionError = message;
  const element = els.campaignBody.querySelector(".campaign-action-error");
  if (element) {
    element.textContent = message ? `⚠ ${message}` : "";
    element.hidden = !message;
    if (message) element.focus();
  }
}

function questionAnswerControl(question, value) {
  let control;
  if (["single_choice", "yes_no"].includes(question.type)) {
    control = document.createElement("select");
    const options = question.type === "yes_no" ? ["", "Yes", "No"] : ["", ...(question.options || [])];
    for (const option of options) {
      const element = document.createElement("option");
      element.value = question.type === "yes_no" ? ({ Yes: "true", No: "false" }[option] || "") : option;
      element.textContent = option || "Select an answer";
      control.appendChild(element);
    }
    if (value !== undefined) control.value = question.type === "yes_no" ? String(value) : String(value);
  } else if (question.type === "multiple_choice") {
    control = document.createElement("div");
    control.className = "campaign-answer-choices";
    for (const option of question.options || []) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = option;
      checkbox.checked = Array.isArray(value) && value.includes(option);
      label.append(checkbox, document.createTextNode(option));
      control.appendChild(label);
    }
  } else {
    control = document.createElement("textarea");
    control.rows = 2;
    control.placeholder = question.type === "reference_or_attachment" ? "Provide a reference or artifact identifier" : "Enter your answer";
    control.value = typeof value === "string" ? value : "";
  }
  control.classList.add("campaign-answer-control");
  return control;
}

function questionAnswerValue(control, question) {
  if (question.type === "multiple_choice") return [...control.querySelectorAll("input:checked")].map((input) => input.value);
  if (question.type === "yes_no") return control.value === "true" ? true : control.value === "false" ? false : null;
  return control.value.trim();
}

function renderPlanningDisposition(campaign) {
  const questions = Array.isArray(campaign.questions) ? campaign.questions : [];
  const claims = Array.isArray(campaign.claims) ? campaign.claims : [];
  const limitations = Array.isArray(campaign.limitations) ? campaign.limitations : [];
  const assumptions = Array.isArray(campaign.assumptions) ? campaign.assumptions : [];
  const isDisposition = ["needs_input", "unsupported"].includes(campaign.status);
  if (!isDisposition && !claims.length && !limitations.length && !assumptions.length) return;
  const section = document.createElement("section");
  section.className = `campaign-disposition ${campaign.status}${isDisposition ? "" : " grounding"}`;
  const heading = campaign.status === "needs_input" ? "more information needed" : campaign.status === "unsupported" ? "campaign unsupported" : "evidence basis";
  const introduction = campaign.status === "needs_input"
    ? "Buddy is waiting for research material or a decision before it can propose a defensible task graph."
    : campaign.status === "unsupported"
      ? (campaign.unsupportedReason || "Buddy could not find a valid path under the current evidence, capabilities, and scope.")
      : "Review the claims and their persisted sources before approving or interpreting this campaign.";
  section.innerHTML = `<div class="campaign-section-head">${heading}</div><div class="campaign-disposition-body"><p>${escapeHtml(introduction)}</p></div>`;
  const body = section.querySelector(".campaign-disposition-body");
  if (isDisposition && questions.length) {
    const list = document.createElement("div");
    list.className = "campaign-question-list";
    for (const question of questions) {
      const item = document.createElement("div");
      item.className = `campaign-question${question.blocking === false ? " optional" : ""}`;
      const options = Array.isArray(question.options) && question.options.length
        ? `<div class="campaign-question-options">${question.options.map((option) => `<span>${escapeHtml(option)}</span>`).join("")}</div>`
        : "";
      const activeAnswer = (campaign.answers || []).filter((answer) => answer.questionKey === question.key && answer.active).at(-1);
      item.innerHTML = `<div class="campaign-question-label">${question.blocking === false ? "optional" : "blocking"}</div><strong>${escapeHtml(question.prompt || question.key || "Question")}</strong>${question.reason ? `<p>${escapeHtml(question.reason)}</p>` : ""}${options}`;
      const input = questionAnswerControl(question, activeAnswer?.value);
      const controlId = `campaign-answer-${campaign.id}-${question.key}`.replace(/[^a-z0-9_-]/gi, "-");
      if (["SELECT", "TEXTAREA"].includes(input.tagName)) {
        input.id = controlId;
        item.querySelector("strong")?.setAttribute("id", `${controlId}-label`);
        input.setAttribute("aria-labelledby", `${controlId}-label`);
      } else {
        input.setAttribute("role", "group");
        item.querySelector("strong")?.setAttribute("id", `${controlId}-label`);
        input.setAttribute("aria-labelledby", `${controlId}-label`);
      }
      const error = document.createElement("div");
      error.className = "campaign-answer-error";
      error.hidden = true;
      item.append(input, error);
      input.dataset.questionKey = question.key;
      list.appendChild(item);
    }
    body.appendChild(list);
    if (campaign.status === "needs_input") {
      const submit = actionButton("submit answers & replan", "campaign-action primary", () => submitCampaignAnswers(campaign, submit));
      body.appendChild(submit);
    }
  }
  if (claims.length) {
    const basis = document.createElement("div");
    basis.className = "campaign-basis";
    basis.innerHTML = `<strong>research basis</strong>${claims.map((claim) => {
      const sources = (claim.sources || []).map((source) => `<button class="campaign-source" data-source-type="${escapeHtml(source.type)}" data-source-id="${escapeHtml(source.id)}">${escapeHtml(`${source.type}:${source.id}`)}</button>`).join("");
      const metadata = [claim.type || "claim", claim.status || "unverified", claim.confidence ? `${claim.confidence} confidence` : null, claim.scope || null].filter(Boolean).join(" · ");
      return `<div class="campaign-claim"><span>${escapeHtml(metadata)}</span>${escapeHtml(claim.text || String(claim))}${sources ? `<div class="campaign-sources">${sources}</div>` : ""}</div>`;
    }).join("")}`;
    for (const source of basis.querySelectorAll(".campaign-source")) {
      source.onclick = () => navigateCampaignSource(campaign, source.dataset.sourceType, source.dataset.sourceId);
    }
    body.appendChild(basis);
  }
  if (assumptions.length) {
    const list = document.createElement("div");
    list.className = "campaign-assumptions";
    list.innerHTML = `<strong>assumptions to test</strong>${assumptions.map((item) => `<div>• ${escapeHtml(item)}</div>`).join("")}`;
    body.appendChild(list);
  }
  if (limitations.length) {
    const limits = document.createElement("div");
    limits.className = "campaign-limitations";
    limits.innerHTML = `<strong>current limitations</strong>${limitations.map((item) => `<div>• ${escapeHtml(item)}</div>`).join("")}`;
    body.appendChild(limits);
  }
  els.campaignBody.appendChild(section);
}

function renderCampaignBasis(campaign) {
  const section = document.createElement("section");
  section.className = "campaign-section campaign-review-basis";
  const methodology = campaign.methodology;
  const device = campaign.deviceSnapshot || {};
  const research = campaign.researchMaterial || {};
  const supplied = Object.entries(research).filter(([, value]) =>
    value != null && value !== "" && (!Array.isArray(value) || value.length));
  const deviceFacts = Object.entries(device).filter(([, value]) => value != null && value !== "").slice(0, 12);
  const externalSources = campaign.externalSources || [];
  section.innerHTML =
    `<div class="campaign-section-head"><span>methodology &amp; endpoint</span><small>reviewed planning basis</small></div>` +
    `<div class="campaign-review-grid">` +
    `<div><b>methodology</b><strong>${escapeHtml(methodology ? `${methodology.name || methodology.key} v${methodology.version || "?"}` : "pending selection")}</strong>` +
    `${methodology?.classificationReason ? `<p>${escapeHtml(methodology.classificationReason)}</p>` : ""}` +
    `${methodology?.candidateKey ? `<p>Candidate withheld: ${escapeHtml(methodology.candidateKey)}</p>` : ""}</div>` +
    `<div><b>endpoint snapshot</b><strong>${escapeHtml(campaign.instanceId || "unknown instance")}</strong>` +
    `${deviceFacts.length ? deviceFacts.map(([key, value]) => `<p>${escapeHtml(key)}: ${escapeHtml(Array.isArray(value) ? value.join(", ") : String(value))}</p>`).join("") : "<p>No additional safe device metadata was captured.</p>"}</div>` +
    `<div class="campaign-review-wide"><b>supplied research material</b>` +
    `${supplied.length ? supplied.map(([key, value]) => `<p><strong>${escapeHtml(key)}</strong> ${escapeHtml(Array.isArray(value) ? value.join(" · ") : String(value))}</p>`).join("") : "<p>No external research material was supplied.</p>"}</div>` +
    `<div class="campaign-review-wide"><b>external source provenance</b>` +
    `${externalSources.length ? externalSources.map((source) => `<p><button class="campaign-source" data-source-type="external_source" data-source-id="${escapeHtml(source.id)}">${escapeHtml(source.id)}</button> <strong>${escapeHtml(source.status)}</strong> · ${escapeHtml(source.extractionStatus || "pending")}<br><span>${escapeHtml(source.originalUri || "unknown URI")}${source.finalUri && source.finalUri !== source.originalUri ? ` → ${escapeHtml(source.finalUri)}` : ""}${source.retrievedAt ? ` · ${escapeHtml(source.retrievedAt)}` : ""}${source.contentSha256 ? ` · SHA-256 ${escapeHtml(source.contentSha256)}` : ""}${source.contentType ? ` · ${escapeHtml(source.contentType)}` : ""}${source.byteLength != null ? ` · ${escapeHtml(source.byteLength)} bytes` : ""}${source.errorCode ? ` · ${escapeHtml(source.errorCode)}` : ""}</span></p>`).join("") : `<p>${campaign.resolveReferences ? "No reference could be resolved into persisted evidence." : "Server-side source resolution was not requested."}</p>`}</div>` +
    `</div>`;
  for (const source of section.querySelectorAll(".campaign-source")) {
    source.onclick = () => navigateCampaignSource(campaign, source.dataset.sourceType, source.dataset.sourceId);
  }
  els.campaignBody.appendChild(section);
}

function canWaiveCampaignControl(campaign) {
  return campaign.status === "awaiting_approval" ||
    (campaign.status === "checkpointing" && (campaign.checkpoints || []).some((checkpoint) => checkpoint.status === "running"));
}

async function waiveCampaignControl(campaign, controlKey, defaultLimitation) {
  const rationale = prompt(`Why is control ${controlKey} unavailable at this review boundary?`);
  if (!rationale) return;
  const claimLimitation = prompt("Required limitation on all resulting claims:", defaultLimitation);
  if (!claimLimitation) return;
  const expiresAt = prompt("Optional waiver expiry (ISO timestamp); leave blank for none:", "") || null;
  setCampaignActionError("");
  try {
    const updated = await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/control-waivers`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision, controlKey, rationale, claimLimitation, expiresAt }),
    });
    campaigns.set(campaign.id, updated);
    renderCampaign(updated);
  } catch (error) {
    setCampaignActionError(`Control waiver failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  }
}

function renderCampaignCriteriaAndControls(campaign) {
  const criteria = campaign.campaignSuccessCriteria || [];
  const research = campaign.researchMaterial || {};
  const controls = [
    research.scopeConstraints ? ["scope", research.scopeConstraints] : null,
    research.disruptionAllowance ? ["disruption", research.disruptionAllowance] : null,
    research.recoveryExpectations ? ["recovery", research.recoveryExpectations] : null,
  ].filter(Boolean);
  const taskControls = campaignTasks(campaign).flatMap((task) => (task.stopConditions || []).map((item) => ({
    taskKey: task.key || task.taskKey,
    condition: item.condition,
    action: item.action,
  })));
  const controlState = campaign.controlState || { status: "not_required", controls: [], limitations: [] };
  const experimentalControls = controlState.controls || [];
  const section = document.createElement("section");
  section.className = "campaign-section";
  section.innerHTML =
    `<div class="campaign-section-head"><span>success criteria &amp; controls</span><small>${criteria.length} campaign criteria</small></div>` +
    `<div class="campaign-review-grid">` +
    `<div><b>campaign success</b>${criteria.length ? criteria.map((criterion, index) => `<p><strong>${escapeHtml(criterion.id || criterion.key || `criterion-${index + 1}`)}</strong> ${escapeHtml(criterion.description || criterion.criterion || String(criterion))}${criterion.measurement ? `<br><span>measure: ${escapeHtml(criterion.measurement)}</span>` : ""}</p>`).join("") : "<p>No campaign-level criterion is declared.</p>"}</div>` +
    `<div><b>experimental controls · ${escapeHtml(controlState.status)}</b>${experimentalControls.length ? experimentalControls.map((control) => `<p><strong>${escapeHtml(control.label || control.key)}</strong> <span class="${campaignStatusClass(control.status)}">${escapeHtml(control.status)}</span><br><span>${escapeHtml(control.runIds?.length || 0)}/${escapeHtml(control.minimumDistinctRuns || 1)} retained · ${escapeHtml(control.passingRunIds?.length || 0)}/${escapeHtml(control.minimumPassingRuns || control.minimumDistinctRuns || 1)} passing · ${escapeHtml(control.controlRole || "other")}</span>${control.waiver ? `<br><span>waiver: ${escapeHtml(control.waiver.rationale)} · claim limit: ${escapeHtml(control.waiver.claimLimitation)}${control.waiver.expiresAt ? ` · expires ${escapeHtml(control.waiver.expiresAt)}` : ""}</span>` : control.reasons?.length ? `<br><span>${control.reasons.map(escapeHtml).join("; ")}</span>${canWaiveCampaignControl(campaign) ? `<button class="campaign-control-waive" data-control-key="${escapeHtml(control.key)}" data-claim-limitation="${escapeHtml(control.claimLimitation || "Claims requiring this control are unsupported.")}">request scoped waiver</button>` : ""}` : ""}</p>`).join("") : "<p>No methodology control is required.</p>"}</div>` +
    `<div><b>experimental boundaries</b>${controls.length ? controls.map(([label, value]) => `<p><strong>${escapeHtml(label)}</strong> ${escapeHtml(String(value))}</p>`).join("") : "<p>No intake-level control or boundary is declared.</p>"}` +
    `${taskControls.length ? `<details><summary>${taskControls.length} task stop conditions</summary>${taskControls.map((item) => `<p><strong>${escapeHtml(item.taskKey)}</strong> ${escapeHtml(item.condition)} → ${escapeHtml(item.action)}</p>`).join("")}</details>` : ""}</div>` +
    `</div>`;
  for (const button of section.querySelectorAll(".campaign-control-waive")) {
    button.onclick = () => waiveCampaignControl(campaign, button.dataset.controlKey, button.dataset.claimLimitation);
  }
  els.campaignBody.appendChild(section);
}

function renderCampaignAuthority(campaign) {
  const review = campaignReview(campaign);
  const section = document.createElement("section");
  section.className = "campaign-section campaign-authority";
  const elevated = review.elevatedTasks || [];
  const approvalHistory = campaign.approvalHistory || [];
  const unresolved = review.unresolvedRecovery || [];
  section.innerHTML =
    `<div class="campaign-section-head"><span>impact &amp; recovery</span><small>maximum planned ${escapeHtml(review.maximumPlannedImpact)} impact</small></div>` +
    `<div class="campaign-authority-body">` +
    `${unresolved.length ? `<div class="campaign-recovery-risk"><strong>Unresolved device-state risk</strong>${unresolved.map((item) => `<div>${escapeHtml(item.taskKey)} cleanup ${escapeHtml(item.status)}${item.cleanup?.steps?.filter((step) => step.status !== "succeeded").map((step) => ` · ${step.error || step.description || step.id}`).map(escapeHtml).join("") || ""}</div>`).join("")}</div>` : ""}` +
    `${elevated.length ? elevated.map((task) => `<article class="campaign-elevated-task"><div><strong>${escapeHtml(task.key)}</strong><span>${escapeHtml(task.impact?.level || "high")} · stage ${escapeHtml(task.stageKey || "current")}</span></div><p>${escapeHtml(task.impact?.rationale || "No impact rationale recorded.")}</p><p><b>recovery</b> ${escapeHtml(task.recovery?.strategy || (task.recovery?.irreversibilityAccepted ? `Irreversible: ${task.recovery.irreversibilityRationale || "accepted"}` : "No recovery commitment recorded."))}</p>${task.recovery?.prerequisites?.length ? `<p><b>known-state prerequisites</b> ${escapeHtml(task.recovery.prerequisites.map((item) => item.description || item.type).join(" · "))}</p>` : ""}${task.recovery?.steps?.length ? `<p>${task.recovery.steps.map((step) => escapeHtml(step)).join(" → ")}</p>` : ""}${task.recovery?.finalizers?.length ? `<p><b>always-run cleanup</b> ${escapeHtml(task.recovery.finalizers.map((item) => `${item.tool}: ${item.description || item.id}`).join(" · "))}</p>` : ""}${task.allowedTools?.length ? `<p><b>tools</b> ${escapeHtml(task.allowedTools.join(", "))}</p>` : ""}</article>`).join("") : "<p class=\"campaign-empty-note\">No high or destructive tasks are planned.</p>"}` +
    `${approvalHistory.length ? `<details class="campaign-approval-history"><summary>prior approval scopes</summary>${approvalHistory.map((item) => `<p>stage <b>${escapeHtml(item.stageKey || "legacy")}</b> through <b>${escapeHtml(item.impactCeiling || "unknown")}</b> · ${escapeHtml((item.releasedTaskKeys || []).join(", ") || `${item.taskCount || 0} legacy tasks`)}</p>`).join("")}</details>` : ""}` +
    `</div>`;
  els.campaignBody.appendChild(section);
}

function renderApprovalDecision(campaign) {
  if (!isReadyReview(campaign)) return;
  const review = campaignReview(campaign);
  const section = document.createElement("section");
  section.className = `campaign-approval-decision ${review.canApprove ? "ready" : "blocked"}`;
  const stage = review.currentStage?.key || campaign.currentStageKey || "current";
  section.innerHTML =
    `<div class="campaign-section-head"><span>approval decision</span><small>stage- and impact-scoped authority</small></div>` +
    `<div class="campaign-approval-body">` +
    `<p>Approve <b>${escapeHtml(stage)}</b> through <b>${escapeHtml(review.impactCeiling)}</b> impact. Only these tasks enter the scheduler:</p>` +
    `<div class="campaign-scope-tasks">${review.releasableTaskKeys.length ? review.releasableTaskKeys.map((key) => `<span>${escapeHtml(key)}</span>`).join("") : "<em>none</em>"}</div>` +
    `<div class="campaign-credential-state"><span class="${review.credentialReadiness.campaignCredential ? "ok" : "missing"}">Corellium campaign token ${review.credentialReadiness.campaignCredential ? "ready" : "missing"}</span><span class="${review.credentialReadiness.anthropicApiKey ? "ok" : "missing"}">Anthropic API key ${review.credentialReadiness.anthropicApiKey ? "ready" : "missing"}</span></div>` +
    `${review.blockingReasons.length ? `<div id="campaign-approval-blockers" class="campaign-approval-blockers"><strong>Approval is blocked because</strong>${review.blockingReasons.map((item) => `<div>• ${escapeHtml(item.message)}</div>`).join("")}</div>` : "<p class=\"campaign-approval-ready\">No approval blockers remain.</p>"}` +
    `<div class="campaign-decision-actions"></div></div>`;
  const actions = section.querySelector(".campaign-decision-actions");
  const approve = actionButton(`approve ${stage} through ${review.impactCeiling} impact`, "campaign-action primary", () => campaignTransition(campaign, "approve"));
  approve.disabled = !review.canApprove;
  if (!review.canApprove) approve.setAttribute("aria-describedby", "campaign-approval-blockers");
  actions.append(approve, actionButton("reject campaign", "campaign-action danger", () => campaignTransition(campaign, "reject")));
  els.campaignBody.appendChild(section);
}

function navigateCampaignSource(campaign, type, id) {
  if (type === "artifact") return openArtifactViewer(id, id);
  if (type === "task_result") {
    const task = campaignTasks(campaign).find((item) => taskResult(item)?.id === id);
    const result = task && taskResult(task);
    if (!result) return setStatus(`task result ${id} is unavailable`);
    const card = [...els.campaignBody.querySelectorAll(".campaign-task")]
      .find((item) => item.dataset.taskId === task.id);
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    card?.querySelector(".task-result")?.setAttribute("open", "");
    return setStatus(`task result ${id}: ${result.summary}`);
  }
  if (type === "answer") {
    const answer = (campaign.answers || []).find((item) => item.id === id);
    return setStatus(answer ? `answer ${answer.questionKey} v${answer.version}: ${JSON.stringify(answer.value)}` : `answer source ${id} is unavailable`);
  }
  if (type === "campaign_input") {
    const value = id === "objective" ? campaign.objective : campaign.researchMaterial?.[id];
    return setStatus(value == null || value === "" ? `campaign input ${id} is unavailable` : `${id}: ${JSON.stringify(value)}`);
  }
  if (type === "device_snapshot") {
    const value = campaign.deviceSnapshot?.[id];
    return setStatus(value == null || value === "" ? `device metadata ${id} is unavailable` : `${id}: ${value}`);
  }
  if (type === "external_source") {
    const source = (campaign.externalSources || []).find((item) => item.id === id);
    if (!source) return setStatus(`external source ${id} is unavailable`);
    const provenance = [source.status, source.extractionStatus, source.retrievedAt, source.contentSha256 && `SHA-256 ${source.contentSha256}`].filter(Boolean).join(" · ");
    return setStatus(`${id}: ${provenance}${source.extractedText ? ` · ${source.extractedText.slice(0, 1000)}` : ""}`);
  }
  setStatus(`${type}:${id}`);
}

async function submitCampaignAnswers(campaign, button) {
  const questions = Array.isArray(campaign.questions) ? campaign.questions : [];
  const answers = [];
  for (const question of questions) {
    const control = els.campaignBody.querySelector(`.campaign-answer-control[data-question-key="${CSS.escape(question.key)}"]`);
    if (!control) continue;
    const value = questionAnswerValue(control, question);
    const empty = value == null || value === "" || (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (question.blocking !== false) {
        const error = control.closest(".campaign-question")?.querySelector(".campaign-answer-error");
        if (error) {
          error.textContent = "An answer is required before replanning.";
          error.hidden = false;
        }
        control.focus?.();
        return setCampaignActionError(`Answer required: ${question.prompt}`);
      }
      continue;
    }
    answers.push({ questionKey: question.key, value });
  }
  if (!answers.length) return setCampaignActionError("Provide at least one answer.");
  button.disabled = true;
  button.textContent = "submitting…";
  try {
    const updated = await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/answers`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision, answers }),
    });
    campaigns.set(campaign.id, updated);
    renderCampaign(updated);
    subscribeCampaign(campaign.id);
  } catch (error) {
    setCampaignActionError(`Answer submission failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  } finally {
    button.disabled = false;
  }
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
  if (c.finished) parts.push(`${c.finished} finished`);
  if (c.satisfied) parts.push(`${c.satisfied} satisfied`);
  if (c.inconclusive) parts.push(`${c.inconclusive} inconclusive`);
  if (c.blocked || c.outcomeBlocked) parts.push(`${(c.blocked || 0) + (c.outcomeBlocked || 0)} blocked`);
  if (c.failed || c.outcomeFailed || c.executionFailed) parts.push(`${(c.failed || c.outcomeFailed || 0) + (c.executionFailed || 0)} failed`);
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
  campaignActionError = "";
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

  const actionError = document.createElement("div");
  actionError.className = "campaign-action-error";
  actionError.tabIndex = -1;
  actionError.setAttribute("role", "alert");
  actionError.textContent = campaignActionError ? `⚠ ${campaignActionError}` : "";
  actionError.hidden = !campaignActionError;
  els.campaignBody.appendChild(actionError);

  const overview = document.createElement("section");
  overview.className = "campaign-overview";
  const counts = campaign.counts || campaignCounts(campaign);
  overview.innerHTML =
    `<div class="campaign-overview-head"><span class="campaign-badge ${campaignStatusClass(campaign.status)}">${escapeHtml(campaign.status || "unknown")}</span><span class="campaign-revision">rev ${Number(campaign.revision || 0)}</span></div>` +
    `<div class="campaign-objective">${escapeHtml(campaign.objective || "")}</div>` +
    `<div class="campaign-intake-summary"><span>${escapeHtml(campaignModeLabel(campaign.campaignMode))}</span><span>${escapeHtml(targetOutcomeLabel(campaign.targetOutcome))}</span>${campaign.disposition ? `<span>${escapeHtml(campaign.disposition)}</span>` : ""}${campaign.methodology ? `<span>${escapeHtml(campaign.methodology.name || campaign.methodology.key)} v${escapeHtml(campaign.methodology.version || "?")}</span>` : ""}</div>` +
    `<div class="campaign-counts">` +
    `<span><b>${counts.ready || 0}</b> ready</span><span><b>${counts.running || 0}</b> running</span>` +
    `<span><b>${counts.finished || 0}</b> finished</span><span><b>${counts.satisfied || 0}</b> satisfied</span>` +
    `<span><b>${counts.inconclusive || 0}</b> inconclusive</span><span><b>${counts.blocked || 0}</b> dependency blocked</span>` +
    `<span><b>${counts.failed || counts.outcomeFailed || 0}</b> outcome failed</span><span><b>${counts.executionFailed || 0}</b> execution failed</span>` +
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

  renderPlanningDisposition(campaign);
  renderCampaignBasis(campaign);

  const quality = campaign.quality;
  if (quality?.findings?.length || quality?.status) {
    const section = document.createElement("section");
    section.className = `campaign-quality ${quality.status || "unknown"}`;
    const findings = quality.findings || [];
    const acknowledged = new Set((campaign.warningAcknowledgements || []).map((item) => item.findingId));
    const material = findings.filter((item) => item.severity === "warning" && item.material !== false);
    const dimensions = quality.scoring?.dimensions || [];
    section.innerHTML =
      `<div class="campaign-section-head"><span>semantic quality</span><span>${escapeHtml(quality.status || "unknown")}${quality.scoring ? ` · ${Number(quality.scoring.aggregate)}/100` : ""}</span></div>` +
      `<div class="campaign-quality-counts"><b>${Number(quality.counts?.blocker || 0)}</b> blockers · <b>${Number(quality.counts?.warning || 0)}</b> warnings · validator ${escapeHtml(quality.validatorVersion || "unknown")} · scoring ${escapeHtml(quality.scoring?.version || "legacy")}</div>` +
      `${campaign.generation ? `<div class="campaign-quality-generation">planner ${escapeHtml(campaign.generation.plannerModel || "unknown")} · critic ${escapeHtml(campaign.generation.criticModel || "unknown")} (${escapeHtml(campaign.generation.criticStatus || quality.critic?.status || "not run")}) · prompts ${escapeHtml(campaign.generation.plannerPromptVersion || "?")}/${escapeHtml(campaign.generation.criticPromptVersion || "?")}</div>` : ""}` +
      `${dimensions.length ? `<div class="campaign-quality-dimensions">${dimensions.map((item) => `<div><span>${escapeHtml(item.id)}</span><b>${Number(item.score)}</b>${item.deductions.length ? `<small>${item.deductions.map((d) => `−${d.points} ${escapeHtml(d.checkId)}`).join(" · ")}</small>` : ""}</div>`).join("")}</div>` : ""}` +
      findings.map((item) => `<div id="${escapeHtml(item.id)}" class="campaign-quality-finding ${escapeHtml(item.severity || "warning")}"><b>${escapeHtml(item.severity || "warning")} · ${escapeHtml(item.category || "semantic")}</b><span>${escapeHtml(item.location || "campaign")}</span><div>${escapeHtml(item.message || "")}</div>${item.remediation ? `<small>${escapeHtml(item.remediation)}</small>` : ""}${item.severity === "warning" && item.material !== false ? `<label class="quality-ack"><input type="checkbox" data-finding-id="${escapeHtml(item.id)}" ${acknowledged.has(item.id) ? "checked disabled" : ""}> I acknowledge this material warning</label>` : ""}</div>`).join("") +
      `${material.some((item) => !acknowledged.has(item.id)) ? '<button class="campaign-action secondary acknowledge-warnings">save warning acknowledgements</button>' : ""}`;
    const acknowledge = section.querySelector(".acknowledge-warnings");
    if (acknowledge) acknowledge.onclick = () => acknowledgeCampaignWarnings(campaign, section, acknowledge);
    els.campaignBody.appendChild(section);
  }

  renderCampaignCriteriaAndControls(campaign);
  renderCampaignStages(campaign);
  renderCampaignAuthority(campaign);

  if (["running", "checkpointing"].includes(campaign.status)) renderSchedulerStrip(campaign);

  if (campaignTasks(campaign).length || !["needs_input", "unsupported"].includes(campaign.status)) {
    const taskSection = document.createElement("section");
    taskSection.className = "campaign-section";
    taskSection.innerHTML = `<div class="campaign-section-head"><span>task graph</span><button class="task-add-btn ${isReadyReview(campaign) ? "" : "hidden"}">+ task</button></div><div class="campaign-task-list"></div>`;
    taskSection.querySelector(".task-add-btn").onclick = () => openTaskModal(campaign);
    els.campaignBody.appendChild(taskSection);
    renderTaskGraph(campaign, taskSection.querySelector(".campaign-task-list"));
  }

  renderCheckpointTimeline(campaign);

  if (campaign.summary || campaign.keyFindings?.length) {
    const summary = document.createElement("section");
    summary.className = "campaign-summary";
    summary.innerHTML = `<div class="campaign-section-head">campaign summary</div><div class="campaign-summary-body">${renderMarkdown(campaign.summary || "")}${(campaign.keyFindings || []).map((f) => `<div class="campaign-finding">• ${escapeHtml(f)}</div>`).join("")}</div>`;
    els.campaignBody.appendChild(summary);
  }

  renderApprovalDecision(campaign);
}

async function acknowledgeCampaignWarnings(campaign, section, button) {
  const findingIds = [...section.querySelectorAll(".quality-ack input:checked:not(:disabled)")]
    .map((input) => input.dataset.findingId);
  if (!findingIds.length) return setStatus("select at least one material warning to acknowledge");
  button.disabled = true;
  try {
    const updated = await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/warning-acknowledgements`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision, findingIds }),
    });
    campaigns.set(campaign.id, updated);
    renderCampaign(updated);
  } catch (error) {
    setCampaignActionError(`Warning acknowledgement failed: ${error.message}`);
  } finally {
    button.disabled = false;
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
  if (INTAKE_EDIT_STATUSES.has(campaign.status)) {
    container.append(actionButton(
      ["needs_input", "unsupported"].includes(campaign.status) ? "revise & replan" : "edit intake",
      "campaign-action secondary",
      () => openCampaignModal(campaign)
    ));
  }
  if (![...TERMINAL_CAMPAIGN_STATUSES, "planning", "awaiting_approval"].includes(campaign.status)) {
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
  const review = campaignReview(campaign);
  const promptText = action === "approve"
    ? `Approve stage ${review.currentStage?.key || campaign.currentStageKey || "current"} through ${review.impactCeiling} impact? This releases: ${review.releasableTaskKeys.join(", ") || "no tasks"}.`
    : `${action === "reject" ? "Reject" : "Cancel"} this campaign${hasWork ? "? Existing results will be retained." : "?"}`;
  if (!confirm(promptText)) return;
  setCampaignActionError("");
  try {
    const updated = await campaignJson(`/campaigns/${encodeURIComponent(campaign.id)}/${action}`, {
      method: "POST",
      body: JSON.stringify({ instanceId, revision: campaign.revision }),
    });
    campaigns.set(campaign.id, updated.campaign || updated);
    await refreshViewedCampaign();
  } catch (error) {
    setCampaignActionError(`${action} failed: ${error.message}`);
    if (error.status === 409) await refreshViewedCampaign();
  }
}

function renderCampaignStages(campaign) {
  const stages = [...(campaign.stages || [])].sort((a, b) =>
    Number(a.order || 0) - Number(b.order || 0));
  if (!stages.length) return;

  const section = document.createElement("section");
  section.className = "campaign-section campaign-stages";
  const approval = campaign.approvalStageKey
    ? `approved ${campaign.approvalStageKey} through ${campaign.approvedImpact || "unknown"} impact`
    : "not yet approved";
  section.innerHTML =
    `<div class="campaign-section-head"><span>progressive stages</span><small>${escapeHtml(approval)}</small></div>` +
    `<div class="campaign-stage-list">${stages.map((stage, index) => {
      const current = stage.key === campaign.currentStageKey;
      const status = stage.gateStatus || (current ? "active" : "locked");
      const criteria = (label, items) => items?.length
        ? `<div class="campaign-stage-criteria"><b>${label}</b>${items.map((item) => `<div>• ${escapeHtml(item)}</div>`).join("")}</div>`
        : "";
      return `<article class="campaign-stage ${escapeHtml(status)} ${current ? "current" : ""}">` +
        `<div class="campaign-stage-head"><span>${index + 1}</span><b>${escapeHtml(stage.key)}</b><em>${escapeHtml(status)}</em></div>` +
        `<p>${escapeHtml(stage.purpose || "")}</p>` +
        `<div class="campaign-stage-meta">impact ceiling ${escapeHtml(stage.maxImpact || "low")}${stage.checkpointAfter ? " · checkpoint required" : ""}</div>` +
        criteria("entry", stage.entryCriteria) + criteria("exit", stage.exitCriteria) +
        `${stage.gateDecision ? `<details><summary>gate decision</summary><pre>${escapeHtml(JSON.stringify(stage.gateDecision, null, 2))}</pre></details>` : ""}` +
        `</article>`;
    }).join("")}</div>`;
  els.campaignBody.appendChild(section);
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
  const orderedStages = [...(campaign.stages || [])].sort((a, b) =>
    Number(a.order || 0) - Number(b.order || 0));
  if (orderedStages.length) {
    const knownStages = new Set(orderedStages.map((stage) => stage.key));
    for (const stage of orderedStages) {
      const lane = document.createElement("div");
      lane.className = `task-stage-label ${stage.key === campaign.currentStageKey ? "current" : ""}`;
      lane.textContent = `${stage.key}${stage.key === campaign.currentStageKey ? " · current" : ""}`;
      container.appendChild(lane);
      for (const task of tasks.filter((item) => item.stageKey === stage.key)) {
        container.appendChild(renderTaskCard(campaign, task));
      }
    }
    for (const task of tasks.filter((item) => !knownStages.has(item.stageKey))) {
      container.appendChild(renderTaskCard(campaign, task));
    }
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
      lane.textContent = `dependency layer ${depth + 1}`;
      container.appendChild(lane);
      lastDepth = depth;
    }
    container.appendChild(renderTaskCard(campaign, task));
  }
}

function renderTaskCard(campaign, task) {
  const card = document.createElement("article");
  card.className = `campaign-task ${campaignStatusClass(task.status)}`;
  card.dataset.taskId = task.id || "";
  const key = task.key || task.taskKey || task.id;
  const deps = taskDependencies(task);
  const resources = taskResources(task);
  const result = taskResult(task);
  const findings = result?.findings || [];
  const checks = result?.acceptanceChecks || [];
  const artifacts = result?.artifacts || result?.artifactRefs || [];
  const runEvidence = result?.runEvidence || [];
  const attempts = task.attemptCount ?? task.attempts?.length ?? 0;
  const maxAttempts = task.maxAttempts ?? task.max_attempts ?? 1;
  card.innerHTML =
    `<div class="task-card-head"><span class="task-key">${escapeHtml(key)}</span><span class="task-status ${campaignStatusClass(task.status)}">${escapeHtml(task.status || "draft")}</span></div>` +
    `<div class="task-card-title">${escapeHtml(task.title || key)}</div>` +
    `<div class="task-card-instructions">${escapeHtml(task.instructions || task.description || "")}</div>` +
    `${task.context ? `<div class="task-contract"><strong>context</strong><div>${escapeHtml(task.context)}</div></div>` : ""}` +
    `${task.objective ? `<div class="task-contract-objective"><b>objective</b> ${escapeHtml(task.objective)}</div>` : ""}` +
    `${(task.inputs || []).length ? `<div class="task-contract"><strong>inputs</strong>${task.inputs.map((item) => `<div>• ${escapeHtml(item)}</div>`).join("")}</div>` : ""}` +
    `${(task.expectedOutputs || []).length ? `<div class="task-contract"><strong>expected outputs</strong>${task.expectedOutputs.map((item) => `<div>• ${escapeHtml(item)}</div>`).join("")}</div>` : ""}` +
    `${(task.acceptanceCriteria || []).length ? `<div class="task-contract"><strong>acceptance</strong>${task.acceptanceCriteria.map((criterion) => `<div><b>${escapeHtml(criterion.id)}</b> ${escapeHtml(criterion.description)} <span>measure: ${escapeHtml(criterion.measurement)}${criterion.evidenceTypes?.length ? ` · evidence: ${escapeHtml(criterion.evidenceTypes.join(", "))}` : ""}</span></div>`).join("")}</div>` : ""}` +
    `${(task.stopConditions || []).length ? `<div class="task-contract"><strong>stop conditions</strong>${task.stopConditions.map((condition) => `<div><b>${escapeHtml(condition.id)}</b> ${escapeHtml(condition.condition)} <span>→ ${escapeHtml(condition.action)}</span></div>`).join("")}</div>` : ""}` +
    `${task.impact ? `<div class="task-contract"><strong>impact ${escapeHtml(task.impact.level || "low")}</strong><div>${escapeHtml(task.impact.rationale || "No rationale recorded")}</div></div>` : ""}` +
    `${task.recovery ? `<div class="task-contract"><strong>recovery</strong><div>${escapeHtml(task.recovery.strategy || (task.recovery.irreversibilityAccepted ? `Irreversible: ${task.recovery.irreversibilityRationale || "accepted"}` : "No recovery strategy recorded"))}</div>${(task.recovery.steps || []).map((step) => `<div>• ${escapeHtml(step)}</div>`).join("")}</div>` : ""}` +
    `${task.evidenceRetention ? `<div class="task-contract"><strong>evidence retention</strong><div>${escapeHtml((task.evidenceRetention.retain || []).join(", ") || "none")}${task.evidenceRetention.rationale ? ` · ${escapeHtml(task.evidenceRetention.rationale)}` : ""}</div></div>` : ""}` +
    `${task.budgets ? `<div class="task-contract-meta">budget ${task.budgets.maxToolCalls ?? "∞"} calls · ${task.budgets.maxDurationSeconds ?? "∞"} seconds · ${task.budgets.maxArtifacts ?? "∞"} artifacts</div>` : ""}` +
    `${(task.dependencyContracts || []).length ? `<div class="task-contract"><strong>dependency terms</strong>${task.dependencyContracts.map((dependency) => `<div><b>${escapeHtml(dependency.taskKey)}</b> outcomes ${escapeHtml((dependency.acceptedOutcomes || ["satisfied"]).join(", "))}${dependency.requiredCriteria?.length ? ` · criteria ${escapeHtml(dependency.requiredCriteria.join(", "))}` : ""}${dependency.requiredEvidenceTypes?.length ? ` · evidence ${escapeHtml(dependency.requiredEvidenceTypes.join(", "))}` : ""}</div>`).join("")}</div>` : ""}` +
    `${deps.length ? `<div class="task-row"><span>after</span><div class="task-chips">${deps.map((d) => `<span>${escapeHtml(d)}</span>`).join("")}</div></div>` : ""}` +
    `${(task.allowedTools || task.allowed_tools || []).length ? `<div class="task-row"><span>tools</span><div class="task-chips tools">${(task.allowedTools || task.allowed_tools).map((d) => `<span>${escapeHtml(d)}</span>`).join("")}</div></div>` : ""}` +
    `${resources.length ? `<div class="task-row"><span>resources</span><div class="task-chips">${resources.map((r) => `<span>${r.mode === "exclusive" ? "🔒" : "∥"} ${escapeHtml(r.key || r.resourceKey || "")}</span>`).join("")}</div></div>` : ""}` +
    `<div class="task-attempts">attempt ${attempts}/${maxAttempts}${task.error ? ` · <b>${escapeHtml(task.error)}</b>` : ""}${task.blockedReason ? ` · waiting: ${escapeHtml(task.blockedReason)}` : ""}</div>` +
    `${result ? `<details class="task-result" open><summary>structured result</summary><div class="task-result-truth"><span class="task-outcome ${campaignStatusClass(result.outcome)}">outcome ${escapeHtml(result.outcome || "legacy_unknown")}</span><span>execution ${escapeHtml(task.status || "unknown")}</span><span>${escapeHtml(result.completionMode || "legacy")} report</span><span>recommend ${escapeHtml(result.recommendedDisposition || "checkpoint")}</span></div><div class="task-result-summary">${renderMarkdown(result.summary || "")}</div>${checks.length ? `<div class="task-acceptance-checks">${checks.map((check) => `<div class="${campaignStatusClass(check.status)}"><b>${escapeHtml(check.criterionId || "criterion")}</b><span>${escapeHtml(check.status || "not_evaluated")}</span><p>${escapeHtml(check.reason || "No reason recorded")}</p>${(check.evidence || []).map((source) => `<button class="campaign-source finding-source" data-source-type="${escapeHtml(source.type)}" data-source-id="${escapeHtml(source.id)}">${escapeHtml(`${source.type}:${source.id}`)}</button>`).join("")}</div>`).join("")}</div>` : ""}${findings.map((f) => {
      const finding = typeof f === "string" ? { claim: f, status: "legacy" } : f;
      const evidence = (finding.evidence || []).map((source) => {
        const type = typeof source === "string" ? source.split(":", 1)[0] : source.type;
        const id = typeof source === "string" ? source.slice(source.indexOf(":") + 1) : source.id;
        return `<button class="campaign-source finding-source" data-source-type="${escapeHtml(type)}" data-source-id="${escapeHtml(id)}">${escapeHtml(`${type}:${id}`)}</button>`;
      }).join("");
      return `<div class="campaign-finding"><div>• ${escapeHtml(finding.claim || finding.text || JSON.stringify(finding))}</div>${evidence ? `<div class="campaign-sources">${evidence}</div>` : ""}</div>`;
    }).join("")}${runEvidence.length ? `<details><summary>${runEvidence.length} reproducibility runs</summary>${runEvidence.map((run) => `<div class="task-artifact"><strong>${escapeHtml(run.runId)}</strong> · ${escapeHtml(run.controlRole)} · ${escapeHtml(run.environmentId)} · ${escapeHtml(run.inputHash)} · ${escapeHtml(run.timestamp)}<br>${escapeHtml((run.controlKeys || []).join(", "))} · signature ${escapeHtml(run.signature)}</div>`).join("")}</details>` : ""}${(result.limitations || []).map((item) => `<div class="task-limitation">limitation · ${escapeHtml(item)}</div>`).join("")}${artifacts.map((a) => `<div class="task-artifact">⊞ ${escapeHtml(typeof a === "string" ? a : a.name || a.id || "artifact")}</div>`).join("")}</details>` : ""}` +
    `<div class="task-actions"></div>`;
  for (const source of card.querySelectorAll(".finding-source")) {
    source.onclick = () => navigateCampaignSource(
      campaign,
      source.dataset.sourceType === "task-result" ? "task_result" : source.dataset.sourceType,
      source.dataset.sourceId
    );
  }
  const actions = card.querySelector(".task-actions");
  if (isReadyReview(campaign) && !["rejected", "cancelled"].includes(task.status)) {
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
  els.taskContext.value = task?.context || "";
  els.taskObjective.value = task?.objective || task?.instructions || "";
  els.taskObjectiveType.value = task?.objectiveType || "investigation";
  const stages = [...(campaign.stages || [])].sort((a, b) =>
    Number(a.order || 0) - Number(b.order || 0));
  els.taskStage.replaceChildren(...stages.map((stage) => {
    const option = document.createElement("option");
    option.value = stage.key;
    option.textContent = `${stage.key} · ${stage.maxImpact || "low"} impact`;
    return option;
  }));
  if (!stages.length) {
    const option = document.createElement("option");
    option.value = task?.stageKey || "";
    option.textContent = task?.stageKey || "legacy campaign";
    els.taskStage.appendChild(option);
  }
  els.taskStage.value = task?.stageKey || campaign.currentStageKey || stages[0]?.key || "";
  els.taskInputs.value = (task?.inputs || []).join("\n");
  els.taskOutputs.value = (task?.expectedOutputs || []).join("\n");
  els.taskCriteria.value = (task?.acceptanceCriteria || []).map((criterion) =>
    `${criterion.id || ""} | ${criterion.description || ""} | ${criterion.measurement || ""} | ${(criterion.evidenceTypes || []).join(", ")} | ${criterion.required === false ? "optional" : "required"}`).join("\n");
  els.taskStopConditions.value = (task?.stopConditions || []).map((condition) =>
    `${condition.id || ""} | ${condition.condition || ""} | ${condition.action || "stop"}`).join("\n");
  els.taskImpact.value = task?.impact?.level || "low";
  els.taskImpactRationale.value = task?.impact?.rationale || "";
  els.taskRecovery.value = task?.recovery?.strategy || "";
  els.taskRecoveryPrerequisites.value = (task?.recovery?.prerequisites || []).map((item) =>
    `${item.id || ""} | ${item.type || "other"} | ${item.description || ""} | ${item.required === false ? "optional" : "required"}`).join("\n");
  els.taskRecoverySteps.value = (task?.recovery?.steps || []).join("\n");
  els.taskRecoveryFinalizers.value = (task?.recovery?.finalizers || []).map((item) =>
    `${item.id || ""} | ${item.tool || ""} | ${JSON.stringify(item.input || {})} | ${item.description || ""} | ${item.mandatory === false ? "optional" : "mandatory"}`).join("\n");
  els.taskIrreversible.checked = task?.recovery?.irreversibilityAccepted === true;
  els.taskIrreversibleRationale.value = task?.recovery?.irreversibilityRationale || "";
  els.taskRetention.value = (task?.evidenceRetention?.retain || []).join(", ");
  els.taskRetentionRationale.value = task?.evidenceRetention?.rationale || "";
  els.taskDependencies.value = task ? (task.dependencyContracts || taskDependencies(task).map((taskKey) => ({ taskKey, acceptedOutcomes: ["satisfied"], requiredCriteria: [], requiredEvidenceTypes: [] })))
    .map((dependency) => `${dependency.taskKey || dependency} | ${(dependency.acceptedOutcomes || ["satisfied"]).join(", ")} | ${(dependency.requiredCriteria || []).join(", ")} | ${(dependency.requiredEvidenceTypes || []).join(", ")}`).join("\n") : "";
  els.taskTools.value = (task?.allowedTools || task?.allowed_tools || []).join(", ");
  els.taskResources.value = task ? taskResources(task).map((r) => `${r.key || r.resourceKey}:${r.mode || "shared"}`).join("\n") : `device:${instanceId}:shared`;
  els.taskPriority.value = task?.priority ?? 0;
  els.taskMaxAttempts.value = task?.maxAttempts ?? task?.max_attempts ?? 2;
  els.taskBudgetCalls.value = task?.budgets?.maxToolCalls ?? "";
  els.taskBudgetDuration.value = task?.budgets?.maxDurationSeconds ?? "";
  els.taskBudgetArtifacts.value = task?.budgets?.maxArtifacts ?? "";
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

function parseLines(value) {
  return value.split("\n").map((line) => line.trim()).filter(Boolean);
}

function parsePipeRows(value, fieldCount, label) {
  return parseLines(value).map((line) => {
    const fields = line.split("|").map((field) => field.trim());
    if (fields.length !== fieldCount || fields.some((field, index) => index < fieldCount - 1 && !field)) {
      throw new Error(`${label} must have ${fieldCount} pipe-separated fields: ${line}`);
    }
    return fields;
  });
}

function optionalInteger(element) {
  return element.value.trim() === "" ? null : Number(element.value);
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
      context: els.taskContext.value.trim(),
      objective: els.taskObjective.value.trim(),
      objectiveType: els.taskObjectiveType.value,
      stageKey: els.taskStage.value,
      inputs: parseLines(els.taskInputs.value),
      expectedOutputs: parseLines(els.taskOutputs.value),
      acceptanceCriteria: parsePipeRows(els.taskCriteria.value, 5, "Acceptance criteria").map(([id, description, measurement, evidence, requirement]) => {
        if (!['required', 'optional'].includes(requirement.toLowerCase())) throw new Error(`Acceptance criterion ${id} must end in required or optional`);
        return { id, description, measurement, evidenceTypes: parseCsv(evidence), required: requirement.toLowerCase() !== "optional" };
      }),
      stopConditions: parsePipeRows(els.taskStopConditions.value, 3, "Stop conditions").map(([id, condition, action]) => ({ id, condition, action })),
      impact: { level: els.taskImpact.value, rationale: els.taskImpactRationale.value.trim() },
      recovery: {
        strategy: els.taskRecovery.value.trim(),
        prerequisites: parsePipeRows(els.taskRecoveryPrerequisites.value, 4, "Known-state prerequisites").map(([id, type, description, requirement]) => {
          const validTypes = new Set(["snapshot", "device_state", "app_state", "debugger_detached", "log_baseline", "other"]);
          if (!validTypes.has(type)) throw new Error(`Known-state prerequisite ${id} has invalid type ${type}`);
          if (!["required", "optional"].includes(requirement.toLowerCase())) throw new Error(`Known-state prerequisite ${id} must end in required or optional`);
          return { id, type, description, required: requirement.toLowerCase() !== "optional" };
        }),
        steps: parseLines(els.taskRecoverySteps.value),
        finalizers: parsePipeRows(els.taskRecoveryFinalizers.value, 5, "Cleanup finalizers").map(([id, tool, input, description, requirement]) => {
          if (!["mandatory", "optional"].includes(requirement.toLowerCase())) throw new Error(`Cleanup finalizer ${id} must end in mandatory or optional`);
          let parsedInput;
          try { parsedInput = JSON.parse(input); } catch { throw new Error(`Cleanup finalizer ${id} input must be valid JSON`); }
          if (!parsedInput || typeof parsedInput !== "object" || Array.isArray(parsedInput)) throw new Error(`Cleanup finalizer ${id} input must be a JSON object`);
          return { id, tool, input: parsedInput, description, mandatory: requirement.toLowerCase() !== "optional" };
        }),
        irreversibilityAccepted: els.taskIrreversible.checked,
        irreversibilityRationale: els.taskIrreversibleRationale.value.trim(),
      },
      evidenceRetention: { retain: parseCsv(els.taskRetention.value), rationale: els.taskRetentionRationale.value.trim() },
      budgets: {
        maxToolCalls: optionalInteger(els.taskBudgetCalls),
        maxDurationSeconds: optionalInteger(els.taskBudgetDuration),
        maxArtifacts: optionalInteger(els.taskBudgetArtifacts),
      },
      dependencyContracts: parsePipeRows(els.taskDependencies.value, 4, "Dependencies").map(([taskKey, outcomes, criteria, evidence]) => {
        const acceptedOutcomes = parseCsv(outcomes);
        const validOutcomes = new Set(["satisfied", "inconclusive", "blocked", "failed"]);
        if (!acceptedOutcomes.length || acceptedOutcomes.some((outcome) => !validOutcomes.has(outcome))) throw new Error(`Dependency ${taskKey} has invalid accepted outcomes`);
        return { taskKey, requiredStatus: "succeeded", acceptedOutcomes, requiredCriteria: parseCsv(criteria), requiredEvidenceTypes: parseCsv(evidence) };
      }),
      allowedTools: parseCsv(els.taskTools.value),
      resources: parseResources(els.taskResources.value),
      priority: Number(els.taskPriority.value) || 0,
      maxAttempts: Number(els.taskMaxAttempts.value) || 1,
    };
    if (!body.key || !body.title || !body.instructions || !body.objective) throw new Error("Key, title, instructions, and objective are required");
    if (!body.expectedOutputs.length || !body.acceptanceCriteria.length) throw new Error("Expected outputs and acceptance criteria are required");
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
  campaignActionError = "";
  try {
    await loadCampaigns();
    renderCampaignList();
    showPanel("campaign-list");
  } catch (error) {
    setStatus(`campaigns: ${error.message}`);
  }
}

const CAMPAIGN_RESEARCH_CONTROLS = {
  sourceMaterial: () => els.campaignSourceMaterial,
  affectedVersions: () => els.campaignAffectedVersions,
  fixedVersions: () => els.campaignFixedVersions,
  knownComponent: () => els.campaignKnownComponent,
  existingEvidence: () => els.campaignExistingEvidence,
  scopeConstraints: () => els.campaignScopeConstraints,
  disruptionAllowance: () => els.campaignDisruptionAllowance,
  recoveryExpectations: () => els.campaignRecoveryExpectations,
};

function campaignResearchMaterial() {
  const material = {
    references: els.campaignReferences.value.split("\n").map((value) => value.trim()).filter(Boolean),
  };
  for (const [field, control] of Object.entries(CAMPAIGN_RESEARCH_CONTROLS)) material[field] = control().value.trim();
  return material;
}

function setCampaignResearchMaterial(material = {}) {
  els.campaignReferences.value = Array.isArray(material.references) ? material.references.join("\n") : "";
  for (const [field, control] of Object.entries(CAMPAIGN_RESEARCH_CONTROLS)) control().value = material[field] || "";
  els.campaignResearch.open = !!(
    els.campaignReferences.value || Object.values(CAMPAIGN_RESEARCH_CONTROLS).some((control) => control().value)
  );
}

async function openCampaignModal(campaign = null) {
  editingCampaignId = campaign?.id || null;
  els.campaignModalTitle.textContent = campaign ? "revise campaign intake" : "create campaign plan";
  els.campaignCreateBtn.textContent = campaign ? "Save & replan" : "Create plan";
  els.campaignObjective.value = campaign?.objective || "";
  els.campaignTargetOutcome.value = campaign?.targetOutcome || "";
  els.campaignMode.value = campaign?.campaignMode || "unspecified";
  els.campaignMethodology.value = campaign?.methodologyRequestedKey || "";
  setCampaignResearchMaterial(campaign?.researchMaterial);
  els.campaignResolveReferences.checked = campaign?.resolveReferences === true;
  els.campaignToken.value = "";
  els.campaignModalNote.textContent = "";
  els.campaignModal.classList.remove("hidden");
  try {
    const data = await campaignJson(`/automation-credential?instanceId=${encodeURIComponent(instanceId)}`);
    els.campaignTokenState.textContent = data.isSet
      ? "A dedicated token is saved. Leave blank to keep it."
      : "Required after approval. Browser session tokens are never saved.";
  } catch { /* submission will surface relevant failures */ }
  setTimeout(() => els.campaignObjective.focus(), 50);
}

function closeCampaignModal() {
  editingCampaignId = null;
  els.campaignModal.classList.add("hidden");
}

async function submitCampaign() {
  const objective = els.campaignObjective.value.trim();
  if (!objective) return;
  const existing = editingCampaignId ? campaigns.get(editingCampaignId) : null;
  if (existing && !confirm("Save these inputs and replace the current draft with a new plan?")) return;
  els.campaignModalNote.textContent = existing ? "replanning…" : "creating plan…";
  els.campaignCreateBtn.disabled = true;
  try {
    const token = els.campaignToken.value.trim();
    if (token) {
      await campaignJson("/automation-credential", {
        method: "POST",
        body: JSON.stringify({ instanceId, token }),
      });
    }
    const intake = {
      instanceId,
      objective,
      campaignMode: els.campaignMode.value,
      targetOutcome: els.campaignTargetOutcome.value || null,
      methodologyRequestedKey: els.campaignMethodology.value || null,
      researchMaterial: campaignResearchMaterial(),
      resolveReferences: els.campaignResolveReferences.checked,
    };
    const data = existing
      ? await campaignJson(`/campaigns/${encodeURIComponent(existing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...intake, revision: existing.revision }),
        })
      : await campaignJson("/campaigns", { method: "POST", body: JSON.stringify(intake) });
    const campaign = data.campaign || data;
    const id = campaign.id || data.campaignId || existing?.id;
    if (!id) throw new Error("Campaign response did not include an id");
    campaigns.set(id, { ...existing, ...campaign, id, objective, status: campaign.status || "planning" });
    closeCampaignModal();
    await openCampaign(id);
  } catch (error) {
    els.campaignModalNote.textContent = `error: ${error.message}`;
    if (error.status === 409 && editingCampaignId) await refreshViewedCampaign();
  } finally {
    els.campaignCreateBtn.disabled = false;
  }
}

// ---- Wire up ---------------------------------------------------------------
els.settingsBtn.onclick = () => els.settings.classList.toggle("hidden");
els.campaignsBtn.onclick = openCampaignList;
els.campaignNewBtn.onclick = () => openCampaignModal();
els.campaignBackBtn.onclick = openCampaignList;
els.campaignModalCancelBtn.onclick = closeCampaignModal;
els.campaignCreateBtn.onclick = submitCampaign;
els.campaignObjective.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    submitCampaign();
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
