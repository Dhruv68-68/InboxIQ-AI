// extension/content.js
(function () {
  const PANEL_ID = "inboxiq-panel-wrap";
  const BTN_ID   = "inboxiq-close-btn";
  const GRIP_ID  = "inboxiq-resize-grip";

  const MIN_PCT = 0.22, MAX_PCT = 0.40, DEFAULT_PCT = 0.25, MIN_PX = 360;
  const vwToPx = p => Math.max(MIN_PX, Math.round(window.innerWidth * p));
  const clamp  = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const defaultWidthPx = () => vwToPx(DEFAULT_PCT);

  // === More robust Gmail name extraction ===
  // --- replace extractGmailName() with this ---
function extractGmailName() {
  try {
    if (!/mail\.google\.com$/.test(location.host)) return null;

    // Scan several likely elements for an aria/alt that includes account info
    const cands = [
      document.querySelector('[aria-label^="Google Account:"]'),
      document.querySelector('[aria-label^="Google Account,"]'),
      document.querySelector('[aria-label*="Google Account"]'),
      document.querySelector('[aria-label^="Account for"]'),
      document.querySelector('a[aria-label*="Account"]'),
      document.querySelector('img[aria-label*="Account"]'),
      document.querySelector('a[aria-label*="@"]'),
    ].filter(Boolean);

    // Helper: title-case from an email local-part like "john.doe_smith"
    const fromLocalPart = (email) => {
      const local = (email || "").split("@")[0];
      if (!local) return null;
      return local
        .split(/[._-]+/g)
        .filter(Boolean)
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .join(" ");
    };

    for (const n of cands) {
      const raw = n.getAttribute("aria-label") || n.getAttribute("alt") || "";
      if (!raw) continue;

      // Try to capture a human name
      const mName1 = raw.match(/Google\s+Account[:,\s]*\s*([^(\n]+)\s*\(/i);
      const mName2 = raw.match(/Account\s+for\s+([^(\n]+)\s*\(/i);
      const mName3 = raw.match(/Google\s+Account[:,\s]*\s*([^(\n]+)$/i); // no parenthesis case
      let candidate = (mName1?.[1] || mName2?.[1] || mName3?.[1] || "").trim();

      // Also capture the email in parentheses as fallback
      const mEmail = raw.match(/\(([^)]+@[^)]+)\)/);
      const email = mEmail?.[1];

      // If the candidate is generic or empty, fallback to email local-part
      const looksGeneric =
        !candidate ||
        /google\s*workspace/i.test(candidate) ||
        /google\s*account/i.test(candidate);

      if (looksGeneric) {
        const pretty = fromLocalPart(email);
        if (pretty) return pretty;
      }

      // If we got a usable name (not an email, not generic), return it
      if (candidate && !/@/.test(candidate)) return candidate;
    }

    // Final fallback: any <img alt="Name"> that doesn't look like an email
    const alt = document.querySelector('img[alt][aria-hidden="true"], img[alt]')?.getAttribute('alt');
    if (alt && !/@/.test(alt) && !/google\s*workspace/i.test(alt)) return alt.trim();

  } catch {}
  return null;
}


  function createPanel() {
    let wrap = document.getElementById(PANEL_ID);
    if (wrap) return wrap;

    wrap = document.createElement("div");
    wrap.id = PANEL_ID;
    Object.assign(wrap.style, {
      position: "fixed", top: "0", right: "0",
      width: defaultWidthPx() + "px", height: "100vh",
      background: "#fff", borderLeft: "1px solid rgba(0,0,0,.08)",
      boxShadow: "0 0 24px rgba(0,0,0,.25)", zIndex: "2147483647",
      transform: "translateX(100%)",
      transition: "transform .22s cubic-bezier(.2,.8,.2,1), opacity .15s ease",
      willChange: "transform", opacity: "0", pointerEvents: "none"
    });

    // Resizer
    const grip = document.createElement("div");
    grip.id = GRIP_ID;
    Object.assign(grip.style, {
      position: "absolute", left: "0", top: "0",
      width: "10px", height: "100%", cursor: "col-resize",
      zIndex: "3", background: "transparent",
      boxShadow: "inset 2px 0 0 rgba(0,0,0,.06)"
    });
    wrap.appendChild(grip);

    // Close button (outside, inherits opacity)
    const closeBtn = document.createElement("button");
    closeBtn.id = BTN_ID; closeBtn.textContent = "×";
    Object.assign(closeBtn.style, {
      position: "absolute", top: "10px", left: "-36px",
      width: "28px", height: "28px", lineHeight: "26px",
      borderRadius: "999px", border: "1px solid rgba(0,0,0,.15)",
      background: "#fff", color: "#333", fontSize: "18px",
      cursor: "pointer", boxShadow: "0 2px 10px rgba(0,0,0,.12)", zIndex: "4"
    });
    closeBtn.title = "Close (Esc)";
    closeBtn.addEventListener("click", hidePanel);
    wrap.appendChild(closeBtn);

    // Build iframe (we'll still pass hash, PLUS postMessage after load)
    const name = extractGmailName();
    const popupURL = chrome.runtime.getURL("popup.html") + (name ? `#name=${encodeURIComponent(name)}` : "");
    const iframe = document.createElement("iframe");
    iframe.src = popupURL;
    Object.assign(iframe.style, {
      position: "absolute", left: "0", top: "0",
      width: "100%", height: "100%", border: "0", display: "block", zIndex: "1"
    });
    wrap.appendChild(iframe);

    // After iframe loads, postMessage the name too (live update)
    iframe.addEventListener("load", () => {
      const n = name || extractGmailName(); // try again after page settles
      if (n) {
        try { iframe.contentWindow.postMessage({ type: "INBOXIQ_SET_NAME", name: n }, "*"); } catch {}
      }
    });

    // Smooth drag-resize
    let dragging = false, startX = 0, startWidth = 0, rafId = null;
    const setWidth = (px) => {
      const minPx = Math.max(MIN_PX, vwToPx(MIN_PCT));
      const maxPx = vwToPx(MAX_PCT);
      wrap.style.width = clamp(px, minPx, maxPx) + "px";
    };
    const onMove = (e) => {
      if (!dragging) return;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const dx = startX - clientX;
      const next = startWidth + dx;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => setWidth(next));
      e.preventDefault?.();
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onUp);
      document.body.style.cursor = "";
      iframe.style.pointerEvents = "";
      document.body.style.userSelect = "";
    };
    const onDown = (e) => {
      dragging = true;
      startX = e.touches ? e.touches[0].clientX : e.clientX;
      startWidth = wrap.getBoundingClientRect().width;
      document.body.style.cursor = "col-resize";
      iframe.style.pointerEvents = "none";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.addEventListener("touchmove", onMove, { passive: false });
      document.addEventListener("touchend", onUp);
    };
    grip.addEventListener("mousedown", onDown);
    grip.addEventListener("touchstart", onDown, { passive: true });
    grip.addEventListener("dblclick", () => setWidth(defaultWidthPx()));

    document.documentElement.appendChild(wrap);
    return wrap;
  }

  function showPanel() {
    const p = createPanel();
    p.style.transform = "translateX(0)";
    p.style.opacity = "1";
    p.style.pointerEvents = "auto";
    p.dataset.open = "1";
  }
  function hidePanel() {
    const p = document.getElementById(PANEL_ID);
    if (!p) return;
    p.style.transform = "translateX(100%)";
    p.style.opacity = "0";
    p.style.pointerEvents = "none";
    p.dataset.open = "0";
  }
  function togglePanel() {
    const p = createPanel();
    p.dataset.open === "1" ? hidePanel() : showPanel();
  }

  // -------------------------------
  // 🆕 NEW: Message listener with email navigation handler
  // -------------------------------
  chrome.runtime.onMessage.addListener((msg, _s, send) => {
    if (msg?.type === "INBOXIQ_PING") { 
      send({ ok: true }); 
      return true; 
    }
    
    if (msg?.type === "INBOXIQ_TOGGLE_PANEL") {
      togglePanel();
      return true;
    }
    
    // 🆕 NEW: Handle email navigation request
    if (msg?.type === "INBOXIQ_NAVIGATE_EMAIL") {
      const messageId = msg.messageId;
      if (messageId) {
        try {
          // Navigate Gmail to the specific email by changing URL hash
          window.location.hash = `#inbox/${messageId}`;
          send({ ok: true });
        } catch (e) {
          console.error("Navigation failed:", e);
          send({ ok: false, error: e.message });
        }
      } else {
        send({ ok: false, error: "No message ID provided" });
      }
      return true; // Keep message channel open for async response
    }
  });
  
  document.addEventListener("keydown", e => { if (e.key === "Escape") hidePanel(); });
})();