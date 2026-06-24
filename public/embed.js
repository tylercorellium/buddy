// Buddy embed loader — injected into the Corellium SPA via index.html.
//
// Responsibilities:
//   • Only activate on a device page (/devices/:instanceId).
//   • Add a small floating launcher button.
//   • Let the user open buddy by typing "/buddy" (when not typing into a field
//     that forwards keystrokes to the device).
//   • Mount a same-origin iframe (/buddy/?instanceId=...) in a draggable,
//     resizable panel. Size is persisted to localStorage.
//
// The iframe is same-origin, so it reads the auth token from localStorage
// itself; we only need to pass the instance id.

(function () {
  if (window.__corelliumBuddyLoaded) return;
  window.__corelliumBuddyLoaded = true;

  const DEVICE_RE = /\/devices\/([0-9a-fA-F-]{8,})/;
  const STORAGE_SIZE_KEY = "buddy:panelSize";
  const MIN_W = 300;
  const MIN_H = 360;
  const DEFAULT_W = 420;
  const DEFAULT_H = 540;

  function instanceId() {
    const m = location.pathname.match(DEVICE_RE);
    return m ? m[1] : null;
  }

  let panel = null;
  let frameWin = null;
  let lastPath = "";

  function loadSize() {
    try { return JSON.parse(localStorage.getItem(STORAGE_SIZE_KEY)) || {}; } catch { return {}; }
  }
  function saveSize(w, h) {
    try { localStorage.setItem(STORAGE_SIZE_KEY, JSON.stringify({ w, h })); } catch {}
  }

  function currentTab() {
    const m = location.pathname.match(/\/devices\/[^/]+\/([^/?#]+)/);
    return m ? m[1] : null;
  }
  function sendContext() {
    if (!frameWin) return;
    try {
      frameWin.postMessage(
        { source: "corellium-buddy-host", type: "context", instanceId: instanceId(), tab: currentTab() },
        location.origin
      );
    } catch {}
  }
  function onNav() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    sendContext();
  }
  function hookNavigation() {
    for (const k of ["pushState", "replaceState"]) {
      const orig = history[k];
      history[k] = function () {
        const r = orig.apply(this, arguments);
        setTimeout(onNav, 0);
        return r;
      };
    }
    window.addEventListener("popstate", onNav);
    setInterval(onNav, 1500);
  }

  // Add JS resize handles to the panel. CSS `resize:both` doesn't work when
  // an iframe covers the corner. We place thin hit-target divs on the right
  // edge, bottom edge, and SE corner, then suppress iframe pointer events
  // while dragging so the mouse doesn't get captured by the frame.
  function addResizeHandles(wrap, frame) {
    const GRIP = 8; // px hit area
    const handles = [
      { cls: "cb-resize-e",  cursor: "ew-resize",   dir: "e"  },
      { cls: "cb-resize-s",  cursor: "ns-resize",   dir: "s"  },
      { cls: "cb-resize-se", cursor: "nwse-resize",  dir: "se" },
    ];

    for (const { cls, cursor, dir } of handles) {
      const el = document.createElement("div");
      el.className = cls;
      el.style.cssText = [
        "position:absolute",
        "z-index:10",
        `cursor:${cursor}`,
        dir === "e"  ? `top:0;right:0;width:${GRIP}px;height:100%;bottom:0` : "",
        dir === "s"  ? `left:0;bottom:0;height:${GRIP}px;width:100%;right:0` : "",
        dir === "se" ? `right:0;bottom:0;width:${GRIP * 2}px;height:${GRIP * 2}px` : "",
      ].filter(Boolean).join(";");

      el.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const startW = wrap.offsetWidth;
        const startH = wrap.offsetHeight;

        // Disable iframe pointer events so the mouse stays on the document.
        frame.style.pointerEvents = "none";

        function onMove(e) {
          let newW = startW;
          let newH = startH;
          if (dir === "e" || dir === "se") newW = Math.max(MIN_W, startW + (e.clientX - startX));
          if (dir === "s" || dir === "se") newH = Math.max(MIN_H, startH + (e.clientY - startY));
          wrap.style.width  = `${newW}px`;
          wrap.style.height = `${newH}px`;
        }
        function onUp(e) {
          frame.style.pointerEvents = "";
          saveSize(wrap.offsetWidth, wrap.offsetHeight);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        }
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      wrap.appendChild(el);
    }
  }

  function buildPanel(id) {
    const wrap = document.createElement("div");
    wrap.id = "corellium-buddy-panel";
    wrap.innerHTML = `
      <div class="cb-titlebar">
        <span class="cb-title">[ ◕‿◕ ] buddy</span>
        <span class="cb-actions">
          <button class="cb-min" title="Minimize">–</button>
          <button class="cb-close" title="Close">✕</button>
        </span>
      </div>
      <iframe class="cb-frame" src="/buddy/?instanceId=${encodeURIComponent(id)}"
              title="Buddy" allow="clipboard-write"></iframe>`;
    document.body.appendChild(wrap);

    const frame = wrap.querySelector(".cb-frame");

    // Focus the iframe on load so the chat input takes the caret immediately.
    frame.addEventListener("load", () => {
      frameWin = frame.contentWindow;
      try { frameWin.focus(); } catch {}
      sendContext();
    });

    // Sync theme with the Corellium SPA.
    const syncTheme = () =>
      wrap.classList.toggle("cb-dark", document.documentElement.classList.contains("dark"));
    syncTheme();
    if (window.MutationObserver) {
      const obs = new MutationObserver(syncTheme);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      wrap.__themeObs = obs;
    }

    const bar = wrap.querySelector(".cb-titlebar");
    wrap.querySelector(".cb-close").onclick = () => closePanel();
    wrap.querySelector(".cb-min").onclick = () => wrap.classList.toggle("cb-minimized");

    // Apply saved (or default) size.
    const saved = loadSize();
    wrap.style.width  = `${Math.max(MIN_W, saved.w || DEFAULT_W)}px`;
    wrap.style.height = `${Math.max(MIN_H, saved.h || DEFAULT_H)}px`;

    // Drag by titlebar.
    let drag = null;
    bar.addEventListener("mousedown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      const r = wrap.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
      e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      wrap.style.left   = `${drag.left + (e.clientX - drag.x)}px`;
      wrap.style.top    = `${drag.top  + (e.clientY - drag.y)}px`;
      wrap.style.right  = "auto";
      wrap.style.bottom = "auto";
    });
    window.addEventListener("mouseup", () => (drag = null));

    addResizeHandles(wrap, frame);

    return wrap;
  }

  function openPanel() {
    const id = instanceId();
    if (!id) {
      alert("Buddy works on a device page (open a virtual device first).");
      return;
    }
    if (panel) {
      panel.classList.remove("cb-minimized");
      return;
    }
    panel = buildPanel(id);
  }

  function closePanel() {
    if (panel) {
      if (panel.__themeObs) panel.__themeObs.disconnect();
      panel.remove();
      panel = null;
      frameWin = null;
    }
  }

  let seq = "";
  function onKey(e) {
    const el = e.target;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || el.isContentEditable) return;
    if (el.closest && el.closest("canvas, [data-device-screen], .device-screen")) return;
    if (e.key === "/") { seq = "/"; return; }
    if (seq.startsWith("/")) {
      if (/^[a-z]$/i.test(e.key)) seq += e.key.toLowerCase();
      else seq = "";
      if (seq === "/buddy") { seq = ""; openPanel(); }
    }
  }

  function addStyles() {
    if (document.getElementById("corellium-buddy-style")) return;
    const s = document.createElement("style");
    s.id = "corellium-buddy-style";
    s.textContent = `
      @keyframes cb-pop {
        0%   { transform: translateY(40px) scale(.6); opacity: 0; }
        60%  { transform: translateY(-8px) scale(1.03); opacity: 1; }
        100% { transform: translateY(0) scale(1); opacity: 1; }
      }
      #corellium-buddy-panel {
        --cb-bg: #ffffff; --cb-line: #e5e5e5; --cb-titlebg: #f5f5f5;
        --cb-fg: #141414; --cb-muted: #707070;
        position: fixed; right: 18px; bottom: 18px; z-index: 2147483000;
        width: 420px; height: 540px; max-width: 92vw; max-height: 92vh;
        display: flex; flex-direction: column; overflow: hidden;
        background: var(--cb-bg); border: 1px solid var(--cb-line); border-radius: 12px;
        box-shadow: 0 10px 40px rgba(0,0,0,.28);
        transform-origin: bottom right;
        animation: cb-pop .4s cubic-bezier(.2,1.35,.4,1) both;
      }
      #corellium-buddy-panel.cb-dark {
        --cb-bg: #141414; --cb-line: #525252; --cb-titlebg: #1f1f1f;
        --cb-fg: #fafafa; --cb-muted: #a3a3a3;
        box-shadow: 0 10px 40px rgba(0,0,0,.6);
      }
      #corellium-buddy-panel.cb-minimized { height: 36px !important; }
      #corellium-buddy-panel .cb-titlebar {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 10px; cursor: move; user-select: none;
        background: var(--cb-titlebg); color: var(--cb-fg);
        border-bottom: 1px solid var(--cb-line);
        font-family: ui-monospace, Menlo, monospace; font-size: 13px; letter-spacing: 1px;
        flex-shrink: 0;
      }
      #corellium-buddy-panel .cb-actions button {
        background: transparent; border: none; color: var(--cb-muted); cursor: pointer;
        font-size: 14px; padding: 0 6px;
      }
      #corellium-buddy-panel .cb-actions button:hover { color: var(--cb-fg); }
      #corellium-buddy-panel .cb-frame { flex: 1; width: 100%; border: none; min-height: 0; background: var(--cb-bg); }
      #corellium-buddy-panel.cb-minimized .cb-frame { display: none; }
      #corellium-buddy-panel .cb-resize-se {
        border-radius: 0 0 12px 0;
      }
    `;
    document.head.appendChild(s);
  }

  function boot() {
    addStyles();
    document.addEventListener("keydown", onKey, true);
    hookNavigation();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
