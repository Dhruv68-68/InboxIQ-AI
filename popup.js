// extension/popup.js
(() => {
  // -------------------------------
  // Config
  // -------------------------------
  const BACKEND = "http://127.0.0.1:8000";
  const ROLE = "Professor";
  const LABELS_LIMIT = 50;

  const INSIGHTS_DEFAULT_HOURS = 24;
  const INSIGHTS_MAX_COUNT = 75;
  const INSIGHTS_FETCH_LIMIT = 100;

  const CALENDAR_FETCH_LIMIT = 100;

  const FIXED_LABELS = ["High", "Mid"]; // visual only, backend infers urgency
  const smartTags = new Set();          // optional user tags (frontend only)

  // -------------------------------
  // DOM refs
  // -------------------------------
  const greetTitle      = document.getElementById("greetTitle");
  const labelBar        = document.getElementById("labelBar");
  const clearBtn        = document.getElementById("clearLabels");
  const customInput     = document.getElementById("customLabel");
  const createBtn       = document.getElementById("createLabel");
  const selectedPreview = document.getElementById("selectedPreview");
  const timeGroup       = document.getElementById("timeWindowGroup");
  const statusArea      = document.getElementById("statusArea");
  const statusAlert     = document.getElementById("statusAlert");
  const suggestionsEl   = document.getElementById("insightsList");
  const toastHost       = document.getElementById("toastHost");

  const resultArea      = document.getElementById("resultArea");
  const resultAlert     = document.getElementById("resultAlert");
  const resultSummary   = document.getElementById("resultSummary");
  const resultSubline   = document.getElementById("resultSubline");
  const ensuredChips    = document.getElementById("ensuredChips");
  const createdChips    = document.getElementById("createdChips");
  const statsBody       = document.getElementById("statsBody");
  const resultFootnote  = document.getElementById("resultFootnote");

  const plannerList     = document.getElementById("plannerList");

  const tabButtons      = document.querySelectorAll(".iq-tab");
  const labelerPane     = document.getElementById("labelerPane");
  const plannerPane     = document.getElementById("plannerPane");

  // -------------------------------
  // Tabs
  // -------------------------------
  tabButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      tabButtons.forEach(b => b.classList.toggle("active", b === btn));
      if (tab === "labeler") {
        labelerPane.classList.add("active");
        plannerPane.classList.remove("active");
      } else {
        plannerPane.classList.add("active");
        labelerPane.classList.remove("active");
      }
    });
  });

  // -------------------------------
  // Greeting
  // -------------------------------
  (function greetFromHash() {
    const hash = new URLSearchParams(location.hash.slice(1));
    const n = (hash.get("name") || "").trim();
    greetTitle.textContent = n ? `Hi ${n}!` : "Hi there!";
  })();

  window.addEventListener("message", (e) => {
    if (e?.data?.type === "INBOXIQ_SET_NAME" && e.data.name) {
      const n = String(e.data.name).trim();
      if (n) greetTitle.textContent = `Hi ${n}!`;
    }
  });

  // -------------------------------
  // Helpers
  // -------------------------------
  function qs(path, params) {
    const u = new URL(path, BACKEND);
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null) {
        u.searchParams.set(k, String(v));
      }
    });
    return u.toString();
  }

  function getAllLabels() {
    return [...FIXED_LABELS, ...smartTags];
  }

  function paintSelectionPreview() {
    if (!selectedPreview) return;
    const labels = getAllLabels();
    selectedPreview.textContent = labels.length
      ? `Labels: ${labels.join(", ")}`
      : "No labels configured";
  }

  function toast(msg, isError = false) {
    const el = document.createElement("div");
    el.className = `inboxiq-toast ${isError ? "error" : ""}`;
    el.textContent = msg;
    toastHost.appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));
    setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => el.remove(), 180);
    }, 2200);
  }

  function chip(text, tone = "secondary") {
    const span = document.createElement("span");
    span.className = `badge rounded-pill text-bg-${tone}`;
    span.textContent = text;
    return span;
  }

  function normalizeUrgency(raw) {
    const s = String(raw || "").toLowerCase();
    if (s === "high") return "high";
    if (s === "medium" || s === "mid") return "medium";
    if (s === "low") return "low";
    return "low";
  }

  function getUrgencyLabel(item) {
    // Try multiple possible server fields to be robust
    return normalizeUrgency(
      item.urgency_label ??
      item.server_urgency ??
      item.ai_urgency ??
      item.urgency ??
      item.level
    );
  }

  function toneForUrgency(label) {
    const l = normalizeUrgency(label);
    if (l === "high") return "danger";
    if (l === "medium") return "warning";
    return "secondary";
  }

  function renderStatsTable(stats = {}) {
    if (!statsBody) return;

    const rows = [
      ["Total fetched (raw search)", stats.totalFetched ?? "—"],
      ["Within cutoff window", stats.withinCutoff ?? "—"],
      ["…already labeled", stats.withinCutoffAlreadyLabeled ?? "—"],
      ["…unlabeled (matched)", stats.withinCutoffUnlabeled ?? "—"],
      ["Older than cutoff (ignored)", stats.olderThanCutoff ?? "—"],
      ...(Number.isFinite(stats.high)   ? [["High (server)", stats.high]]     : []),
      ...(Number.isFinite(stats.medium) ? [["Medium (server)", stats.medium]] : []),
      ...(Number.isFinite(stats.low)    ? [["Low (server)", stats.low]]       : []),
    ];

    statsBody.innerHTML = "";
    for (const [k, v] of rows) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<th class="fw-normal text-muted small">${k}</th><td class="text-end">${v}</td>`;
      statsBody.appendChild(tr);
    }
  }

  // -------------------------------
  // Status strip (loading)
  // -------------------------------
  function showStatus(msg) {
    if (!statusArea || !statusAlert) return;
    statusAlert.textContent = msg;
    statusArea.classList.remove("d-none");
    statusArea.classList.remove("slide-out");
    void statusArea.offsetWidth; // force reflow
    statusArea.classList.add("slide-in");
  }

  function hideStatus() {
    if (!statusArea || !statusAlert) return;
    statusArea.classList.remove("slide-in");
    statusArea.classList.add("slide-out");
    setTimeout(() => {
      statusArea.classList.add("d-none");
      statusAlert.textContent = "";
    }, 300);
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  async function runLoadingSequence() {
    showStatus("Fetching emails…");
    await sleep(700);
    showStatus("Labelling emails…");
    await sleep(700);
    showStatus("Almost done…");
    await sleep(500);
  }

  // -------------------------------
  // Navigate Gmail to specific email
  // -------------------------------
  function openEmailInGmail(messageId) {
    if (!messageId || typeof messageId !== "string") {
      toast("Email ID not available", true);
      return;
    }

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || !tabs[0]) {
        toast("Gmail tab not found", true);
        return;
      }

      chrome.tabs.sendMessage(
        tabs[0].id,
        { type: "INBOXIQ_NAVIGATE_EMAIL", messageId },
        (response) => {
          if (chrome.runtime.lastError) {
            console.error("Navigation error:", chrome.runtime.lastError);
            toast("Failed to open email", true);
          } else if (response?.ok) {
            toast("Opening email in Gmail...");
          }
        }
      );
    });
  }

  // -------------------------------
  // Top emails container
  // -------------------------------
  function ensureTopEmailsContainer() {
    const detailsBody = document.querySelector("#resultDetails .card-body");
    if (!detailsBody) return null;

    let host = document.getElementById("topEmails");
    if (!host) {
      host = document.createElement("div");
      host.id = "topEmails";
      host.className = "mt-3";

      const h = document.createElement("div");
      h.className = "fw-medium small mb-1";
      h.textContent = "Top emails (by server urgency)";
      host.appendChild(h);

      const list = document.createElement("div");
      list.id = "topEmailsList";
      list.className = "d-flex flex-column gap-2";
      host.appendChild(list);

      detailsBody.appendChild(host);
    }
    return host.querySelector("#topEmailsList");
  }

  function renderTopEmails(items = []) {
    const list = ensureTopEmailsContainer();
    if (!list) return;

    list.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "text-muted small";
      empty.textContent = "No emails to show.";
      list.appendChild(empty);
      return;
    }

    for (const it of items) {
      const card = document.createElement("div");
      card.className = "border rounded p-2";
      card.style.cursor = "pointer";
      card.style.transition = "all 0.15s ease";

      card.addEventListener("mouseenter", () => {
        card.style.backgroundColor = "#f8f9fa";
        card.style.boxShadow = "0 2px 8px rgba(0,0,0,0.08)";
        card.style.transform = "translateY(-1px)";
      });
      card.addEventListener("mouseleave", () => {
        card.style.backgroundColor = "";
        card.style.boxShadow = "";
        card.style.transform = "";
      });

      card.addEventListener("click", () => {
        openEmailInGmail(it.message_id || it.id);
      });

      const head = document.createElement("div");
      head.className = "d-flex align-items-start gap-2 mb-1";

      const title = document.createElement("div");
      title.className = "fw-semibold small flex-fill text-truncate";
      title.title = it.subject || "";
      title.textContent = it.subject || "(no subject)";

      const urgency = getUrgencyLabel(it);
      const badge = chip(urgency.toUpperCase(), toneForUrgency(urgency));

      head.appendChild(title);
      head.appendChild(badge);

      const meta = document.createElement("div");
      meta.className = "text-muted small text-truncate";
      meta.textContent = it.sender || it.from || "";

      const reason = document.createElement("div");
      reason.className = "small";
      reason.textContent = it.urgency_reason || it.snippet || "";

      card.appendChild(head);
      card.appendChild(meta);
      card.appendChild(reason);
      list.appendChild(card);
    }
  }

  // -------------------------------
  // Render batch result
  // -------------------------------
  function renderBatchResult(data) {
    if (!resultArea || !resultAlert) return;

    resultAlert.classList.toggle("alert-success", !!data.ok);
    resultAlert.classList.toggle("alert-danger", !data.ok);

    if (!data.ok) {
      resultSummary.textContent = "Failed to label emails.";
      resultSubline.textContent = data.error || "Unknown error";
      if (ensuredChips) ensuredChips.innerHTML = "";
      if (createdChips) createdChips.innerHTML = "";
      renderStatsTable({});
      if (resultFootnote) resultFootnote.textContent = "";
      const list = document.getElementById("topEmailsList");
      if (list) list.innerHTML = "";
      resultArea.hidden = false;
      toast("Labeling failed.", true);
      return;
    }

    const within = data.stats?.withinCutoff ?? data.matched ?? data.labeled ?? 0;

    if ((data.labeled ?? 0) === 0) {
      resultSummary.textContent = `No unlabeled emails in the last ${data.windowHours}h`;
    } else {
      resultSummary.textContent = `Labeled ${data.labeled} of ${within} recent emails`;
    }

    const labelsText = data.requestedLabels?.length
      ? data.requestedLabels.join(", ")
      : "AI priorities";
    resultSubline.textContent =
      `Window: last ${data.windowHours}h • Labels: ${labelsText}`;

    if (ensuredChips) {
      ensuredChips.innerHTML = "";
      (data.ensuredLabels || []).forEach((n) =>
        ensuredChips.appendChild(chip(n, "secondary"))
      );
    }

    if (createdChips) {
      createdChips.innerHTML = "";
      const created = data.createdLabels || [];
      if (created.length) {
        created.forEach((n) => createdChips.appendChild(chip(n, "success")));
      } else {
        createdChips.appendChild(chip("None this run", "light"));
      }
    }

    renderStatsTable(data.stats || {});

    if (resultFootnote) {
      const q = data.queryInfo?.gmailQuery || "GET /api/v1/emails/labels (server)";
      const cutoff = data.cutoffISO || "—";
      const ts = data.ts || "";
      resultFootnote.textContent = `${q} • Cutoff: ${cutoff} • ${ts}`;
    }

    if (Array.isArray(data.topEmails)) {
      renderTopEmails(data.topEmails);
    }

    resultArea.hidden = false;
    toast(`Labeled ${data.labeled ?? 0} emails.`);
  }

  // -------------------------------
  // Smart tags UI
  // -------------------------------
  function renderSmartTags() {
    if (!labelBar) return;
    labelBar.innerHTML = "";
    smartTags.forEach((label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn iq-chip iq-chip-smart";
      btn.dataset.label = label;

      const textSpan = document.createElement("span");
      textSpan.textContent = label;

      const xSpan = document.createElement("span");
      xSpan.className = "iq-chip-remove";
      xSpan.textContent = "✕";

      btn.appendChild(textSpan);
      btn.appendChild(xSpan);
      labelBar.appendChild(btn);
    });
  }

  // remove a specific smart tag when clicking the X
  if (labelBar) {
    labelBar.addEventListener("click", (e) => {
      const removeEl = e.target.closest(".iq-chip-remove");
      if (!removeEl) return;
      const chipEl = removeEl.closest(".iq-chip-smart");
      if (!chipEl) return;
      const label = chipEl.dataset.label;
      if (!label) return;

      smartTags.delete(label);
      renderSmartTags();
      paintSelectionPreview();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      smartTags.clear();
      renderSmartTags();
      paintSelectionPreview();
    });
  }

  if (createBtn) {
    createBtn.addEventListener("click", () => {
      const label = (customInput.value || "").trim();
      if (!label) return;

      if (FIXED_LABELS.some((l) => l.toLowerCase() === label.toLowerCase())) {
        toast("High and Mid are already selected.", true);
        return;
      }
      if ([...smartTags].some((l) => l.toLowerCase() === label.toLowerCase())) {
        toast("Tag already added.", true);
        return;
      }

      smartTags.add(label);
      customInput.value = "";
      renderSmartTags();
      paintSelectionPreview();
      toast("Smart tag added.");
    });
  }

  // -------------------------------
  // Batch label (GET /api/v1/emails/labels)
  // -------------------------------
  async function runBatch(windowHours) {
    const labelNames = getAllLabels(); // for UI only

    const buttons = [...timeGroup.querySelectorAll("button[data-hours]")];
    buttons.forEach((b) => (b.disabled = true));

    try {
      const loadingPromise = runLoadingSequence();

      const url = qs("/api/v1/emails/labels", {
        role: ROLE,
        limit: LABELS_LIMIT,
        hours: windowHours,
      });

      const r = await fetch(url);
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json();

      await loadingPromise;
      showStatus("Done");
      setTimeout(hideStatus, 800);

      const rawItems =
        Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : [];
      const items = rawItems || [];

      // compute distribution from items if server didn't send stats
      const dist = items.reduce((acc, it) => {
        const k = getUrgencyLabel(it); // "high"/"medium"/"low"
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {});

      const priority = { high: 0, medium: 1, low: 2 };
      const sorted = [...items].sort((a, b) => {
        const la = priority[getUrgencyLabel(a)] ?? 2;
        const lb = priority[getUrgencyLabel(b)] ?? 2;
        return la - lb;
      });

      const now = Date.now();
      const adapted = {
        ok: true,
        labeled: items.length,
        windowHours,
        requestedLabels: labelNames,
        ensuredLabels: ["AI/High", "AI/Medium", "AI/Low"],
        createdLabels: Array.from(smartTags),
        stats: {
          totalFetched: items.length,
          withinCutoff: items.length,
          withinCutoffAlreadyLabeled: data.stats?.withinCutoffAlreadyLabeled ?? 0,
          withinCutoffUnlabeled:
            data.stats?.withinCutoffUnlabeled ?? items.length,
          olderThanCutoff: data.stats?.olderThanCutoff ?? 0,
          high: dist.high || 0,
          medium: dist.medium || 0,
          low: dist.low || 0,
        },
        queryInfo: {
          gmailQuery: `GET /api/v1/emails/labels?role=${ROLE}&limit=${LABELS_LIMIT}&hours=${windowHours}`,
        },
        cutoffISO: new Date(now - windowHours * 3600_000).toISOString(),
        ts: new Date(now).toLocaleString(),
        topEmails: sorted, // show all, already sorted
      };

      renderBatchResult(adapted);
      if (items.length) {
        console.log("Sample labeled emails:", items.slice(0, 5));
      }
    } catch (err) {
      console.error("runBatch error:", err);
      showStatus("Something went wrong");
      setTimeout(hideStatus, 1200);
      renderBatchResult({ ok: false, error: String(err) });
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  // -------------------------------
  // Live insights (Labeler) – hover only
  // -------------------------------
  async function fetchLiveInsights(hours = INSIGHTS_DEFAULT_HOURS) {
    if (!suggestionsEl) return;
    try {
      const url = qs("/api/v1/insights/", {
        role: ROLE,
        hours,
        max_count: INSIGHTS_MAX_COUNT,
        fetch_limit: INSIGHTS_FETCH_LIMIT,
      });

      const r = await fetch(url);
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json();

      const items = (data.live_suggestions || []).map((s, i) => ({
        id: s.email_ids?.[0] || `s-${i}`,
        title: s.title,
        description: s.description || s.type || "",
      }));

      paintInsights(items);
    } catch (err) {
      console.error("Live insights failed:", err);
      paintInsights([]);
    }
  }

  function paintInsights(items) {
    suggestionsEl.innerHTML = "";
    if (!items?.length) {
      suggestionsEl.innerHTML = '<div class="iq-muted">No insights right now.</div>';
      return;
    }

    for (const s of items) {
      const pill = document.createElement("div");
      pill.className = "iq-suggest-pill";
      pill.title = s.description || "";
      pill.innerHTML = `<span class="iq-suggest-pill-icon">✨</span><span>${s.title}</span>`;
      suggestionsEl.appendChild(pill);
    }
  }

  // -------------------------------
  // Planner helpers & suggestions
  // -------------------------------
  function formatEventTime(startISO, endISO) {
    if (!startISO) return "";

    const start = new Date(startISO);
    if (Number.isNaN(start.getTime())) return "";

    const day = start.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });

    const startTime = start.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });

    if (!endISO) {
      return `${day} · ${startTime}`;
    }

    const end = new Date(endISO);
    if (Number.isNaN(end.getTime())) {
      return `${day} · ${startTime}`;
    }

    const sameDay =
      start.getFullYear() === end.getFullYear() &&
      start.getMonth() === end.getMonth() &&
      start.getDate() === end.getDate();

    const endTime = end.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });

    return sameDay
      ? `${day} · ${startTime}–${endTime}`
      : `${day} · ${startTime} → ${endTime}`;
  }

  async function fetchPlannerSuggestions(hours = INSIGHTS_DEFAULT_HOURS) {
    if (!plannerList) return;

    try {
      const url = qs("/api/v1/calendar/suggestions", {
        hours,
        fetch_limit: CALENDAR_FETCH_LIMIT,
      });

      const r = await fetch(url);
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json();

      let items = [];

      const rawSuggestions = Array.isArray(data.suggestions)
        ? data.suggestions
        : Array.isArray(data) ? data : [];

      items = rawSuggestions.map((s, i) => ({
        id: s.message_id || s.thread_id || s.id || `p-${i}`,
        title: s.event_title || s.title || s.email_subject || "Calendar suggestion",
        subject: s.email_subject || "",
        description: s.location || s.description || s.reason || "",
        calendarUrl:
          s.add_to_calendar_link ||
          s.calendar_url ||
          "https://calendar.google.com/calendar/u/0/r",
        start: s.start || s.start_time || s.start_iso || s.startISO || null,
        end: s.end || s.end_time || s.end_iso || s.endISO || null,
      }));

      paintPlanner(items);
    } catch (err) {
      console.error("Planner suggestions failed:", err);
      paintPlanner([]);
    }
  }

  function paintPlanner(items) {
    plannerList.innerHTML = "";

    if (!items || !items.length) {
      items = [
        {
          id: "demo-1",
          title: "Smith's Got Talent",
          subject: "Smith's Got Talent!!",
          description: "Tyser Auditorium, 1212 Van Munching Hall",
          calendarUrl: "https://calendar.google.com/calendar/u/0/r",
          start: "2025-11-20T18:30:00-05:00",
          end: "2025-11-20T21:30:00-05:00",
        },
      ];
    }

    for (const s of items) {
      const a = document.createElement("a");
      a.className = "iq-plan-card";
      a.href = s.calendarUrl || "https://calendar.google.com/calendar/u/0/r";
      a.target = "_blank";
      a.rel = "noopener noreferrer";

      const inner = document.createElement("div");
      inner.className = "iq-plan-card-inner";

      const iconWrap = document.createElement("div");
      iconWrap.className = "iq-plan-note-icon";
      iconWrap.innerHTML = `
        <img src="icons/planner_outline.png"
             alt=""
             class="iq-plan-note-icon-img" />
      `;

      const textWrap = document.createElement("div");
      textWrap.className = "iq-plan-text";

      const titleEl = document.createElement("div");
      titleEl.className = "iq-plan-title";
      titleEl.textContent = s.title || "Review this";
      textWrap.appendChild(titleEl);

      const metaText = formatEventTime(s.start, s.end);
      if (metaText) {
        const metaEl = document.createElement("div");
        metaEl.className = "iq-plan-meta";
        metaEl.textContent = metaText;
        textWrap.appendChild(metaEl);
      }

      if (s.subject) {
        const subjEl = document.createElement("div");
        subjEl.className = "iq-plan-subject";
        subjEl.textContent = s.subject;
        textWrap.appendChild(subjEl);
      }

      if (s.description) {
        const descEl = document.createElement("div");
        descEl.className = "iq-plan-desc";
        descEl.textContent = s.description;
        textWrap.appendChild(descEl);
      }

      inner.appendChild(iconWrap);
      inner.appendChild(textWrap);
      a.appendChild(inner);
      plannerList.appendChild(a);
    }
  }

  // -------------------------------
  // Time window buttons
  // -------------------------------
  if (timeGroup) {
    timeGroup.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-hours]");
      if (!btn) return;
      const hours = Number(btn.dataset.hours || 0) || INSIGHTS_DEFAULT_HOURS;

      // Label emails for this window
      runBatch(hours);
      // Refresh insights for the same window
      fetchLiveInsights(hours);
      // Refresh planner suggestions (calendar) for same window
      fetchPlannerSuggestions(hours);
    });
  }

  // -------------------------------
  // Boot
  // -------------------------------
  renderSmartTags();
  paintSelectionPreview();
  fetchLiveInsights(INSIGHTS_DEFAULT_HOURS);
  fetchPlannerSuggestions(INSIGHTS_DEFAULT_HOURS);
})();