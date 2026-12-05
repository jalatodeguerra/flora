const STORAGE_KEYS = {
  baseUrl: "flora.baseUrl",
  token: "flora.token",
  theme: "flora.theme",
};

const KANBAN_COLUMNS = [
  { key: "todo", apiStatus: "backlog", label: "To Do", next: "in_progress", nextLabel: "Start" },
  { key: "in_progress", apiStatus: "in_progress", label: "In Progress", next: "in_review", nextLabel: "Review" },
  { key: "in_review", apiStatus: "in_review", label: "In Review", next: "done", nextLabel: "Done" },
  { key: "blocked", apiStatus: "blocked", label: "Blocked", next: "in_progress", nextLabel: "Resume" },
  { key: "done", apiStatus: "done", label: "Done", next: null, nextLabel: null },
];

const state = {
  baseUrl: (localStorage.getItem(STORAGE_KEYS.baseUrl) || window.location.origin).replace(/\/+$/, ""),
  token: localStorage.getItem(STORAGE_KEYS.token) || "",
  theme: localStorage.getItem(STORAGE_KEYS.theme) || "dark",
  connected: false,
  authRequired: false,
  activeView: "chat",
  selectionType: "bot", // "bot" | "room" | "inbox"
  selectedBotId: null,
  selectedThreadId: null,
  selectedGroupId: null,
  selectedRoomId: null,
  selectedBbDoc: null,
  bots: [],
  groups: [],
  rooms: [],
  roomDetails: new Map(),
  threadsByBot: new Map(),
  messages: [],
  streamItems: [],
  liveAssistantDraft: null,
  isTurnRunning: false,
  models: [],
  tasks: [],
  bbDocs: [],
  bbCurrentDoc: null,
  approvals: [],
  drafts: [],
  auditLog: [],
  stats: { cache_hit_pct: 0, estimated_usd: 0, message_count: 0 },
  skills: [],
  globalSseAbort: null,
  streamSseAbort: null,
};

// ---- Safe DOM helpers ----
const $ = (id) => document.getElementById(id);

function clearEl(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function el(tag, opts = {}, children = []) {
  const node = document.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.id) node.id = opts.id;
  if (opts.type) node.type = opts.type;
  if (opts.value !== undefined) node.value = opts.value;
  if (opts.title) node.title = opts.title;
  if (opts.text !== undefined) node.textContent = opts.text;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
  }
  if (opts.onClick) node.addEventListener("click", opts.onClick);
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function showToast(message, kind = "info") {
  const container = $("toast-container");
  const toast = el("div", {
    className: `toast ${kind === "error" ? "error" : kind === "warn" ? "warn" : ""}`,
    text: message,
  });
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

// ---- Theme & Navigation Rail ----
function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
  $("btn-theme-toggle").textContent = state.theme === "dark" ? "Light" : "Dark";
}

function setConnectionStatus(status, label) {
  const dot = $("connection-dot");
  dot.className = `status-dot ${status}`;
  $("connection-label").textContent = label;
}

// ---- HTTP + Fetch SSE Client ----
async function apiRequest(path, options = {}) {
  const url = `${state.baseUrl}${path}`;
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set("Authorization", `Bearer ${state.token}`);
  }
  if (options.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(url, {
    ...options,
    headers,
    body: options.body !== undefined && typeof options.body !== "string"
      ? JSON.stringify(options.body)
      : options.body,
  });

  const text = await resp.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (resp.status === 401) {
    state.authRequired = true;
    state.connected = false;
    setConnectionStatus("auth", "Auth needed");
    $("auth-gate-banner").classList.remove("hidden");
    throw new Error((data && data.error) || "Unauthorized: valid bearer token required");
  }

  if (!resp.ok) {
    throw new Error((data && data.error) || `HTTP ${resp.status}`);
  }

  return data;
}

async function connectSSE(path, onEvent, signal) {
  const url = `${state.baseUrl}${path}`;
  const headers = new Headers({ Accept: "text/event-stream" });
  if (state.token) {
    headers.set("Authorization", `Bearer ${state.token}`);
  }

  const resp = await fetch(url, { method: "GET", headers, signal });
  if (resp.status === 401) {
    state.authRequired = true;
    setConnectionStatus("auth", "Auth needed");
    $("auth-gate-banner").classList.remove("hidden");
    return;
  }
  if (!resp.ok || !resp.body) {
    throw new Error(`SSE HTTP ${resp.status}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let currentId = "";
  let dataLines = [];

  const dispatchFrame = () => {
    if (dataLines.length === 0) {
      currentEvent = "message";
      currentId = "";
      return;
    }
    const rawData = dataLines.join("\n");
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep raw string
    }
    onEvent({ event: currentEvent, id: currentId, data: parsed });
    currentEvent = "message";
    currentId = "";
    dataLines = [];
  };

  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nlIdx;
    while ((nlIdx = buffer.indexOf("\n")) !== -1) {
      let line = buffer.slice(0, nlIdx);
      buffer = buffer.slice(nlIdx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);

      if (line === "") {
        dispatchFrame();
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith("id:")) {
        currentId = line.slice(3).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
}

function startGlobalSSE() {
  if (state.globalSseAbort) {
    state.globalSseAbort.abort();
  }
  if (!state.token) return;
  const ac = new AbortController();
  state.globalSseAbort = ac;

  const loop = async () => {
    while (!ac.signal.aborted) {
      try {
        await connectSSE("/v1/events", handleGlobalEvent, ac.signal);
      } catch (err) {
        if (ac.signal.aborted) return;
        console.warn("Global SSE disconnected:", err);
      }
      if (ac.signal.aborted) return;
      await new Promise((r) => setTimeout(r, 2500));
    }
  };
  loop();
}

function handleGlobalEvent({ event, data }) {
  if (event === "ready") {
    state.connected = true;
    state.authRequired = false;
    setConnectionStatus("connected", "Connected");
    $("auth-gate-banner").classList.add("hidden");
    return;
  }

  const evType = (data && data.event_type) || event;
  if (
    evType === "bot_created" ||
    evType === "bot_updated" ||
    evType === "bot_deleted" ||
    evType === "models_updated"
  ) {
    refreshBots();
  } else if (
    evType === "group_created" ||
    evType === "group_deleted" ||
    evType === "group_spawned" ||
    evType === "room_created" ||
    evType === "room_paused" ||
    evType === "room_resumed" ||
    evType === "room_member_added" ||
    evType === "room_member_removed"
  ) {
    refreshGroupsAndRooms();
  } else if (evType === "task_created" || evType === "task_updated" || evType === "task_unlocked") {
    if (state.activeView === "board") refreshTasks();
  } else if (evType === "approval_required" || evType === "approval_resolved") {
    refreshInbox();
    if (state.selectionType === "bot" && state.selectedThreadId) renderInlineApprovals();
  } else if (evType === "draft_created" || evType === "draft_updated" || evType === "draft_executed" || evType === "draft_discarded") {
    refreshInbox();
  } else if (evType === "blackboard_updated") {
    if (state.activeView === "blackboard") loadBlackboardDocs();
  } else if (evType === "skill_learned" || evType === "skill_archived") {
    if (state.activeView === "blackboard") loadBotSkills();
  } else if (evType === "done" || evType === "routine_completed") {
    refreshStats();
  }
}

// ---- Helpers ----
function getBotById(id) {
  return state.bots.find((b) => b.id === id) || null;
}

function getCoordinatorBot() {
  return state.bots.find((b) => b.is_coordinator || b.name === "chief") || state.bots[0] || null;
}

function getGroupById(id) {
  return state.groups.find((g) => g.id === id) || null;
}

function getRoomById(id) {
  return state.rooms.find((r) => r.id === id) || null;
}

function skillSlugFromSummary(skill) {
  if (skill && skill.path) {
    const parts = skill.path.split(/[/\\]+/).filter(Boolean);
    if (parts.length >= 2 && parts[parts.length - 1].toUpperCase() === "SKILL.MD") {
      return parts[parts.length - 2];
    }
  }
  return String((skill && skill.name) || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeTaskColumnKey(status) {
  const s = String(status || "backlog").toLowerCase();
  if (s === "backlog" || s === "todo") return "todo";
  if (s === "in_progress" || s === "in_review" || s === "blocked" || s === "done") return s;
  return "todo";
}

// ---- Data Loaders ----
async function refreshStats() {
  try {
    const stats = await apiRequest("/v1/stats");
    state.stats = stats;
    const hit = Number(stats.cache_hit_pct || 0).toFixed(1);
    const usd = Number(stats.estimated_usd || 0).toFixed(4);
    $("telemetry-cache-pct").textContent = `${hit}%`;
    $("telemetry-cost-usd").textContent = `$${usd}`;
  } catch {
    // Ignore transient stats errors
  }
}

async function refreshModels() {
  try {
    const res = await apiRequest("/v1/models");
    state.models = res.models || [];
    const dl = $("datalist-models");
    clearEl(dl);
    const seen = new Set();
    for (const m of state.models) {
      const full = m.model_id.includes("/") ? m.model_id : `${m.provider_id}/${m.model_id}`;
      if (seen.has(full)) continue;
      seen.add(full);
      dl.appendChild(el("option", { value: full }));
    }
  } catch {
    // Models cache may be empty
  }
}

async function refreshBots() {
  const res = await apiRequest("/v1/bots");
  state.bots = res.bots || [];
  if (!state.selectedBotId) {
    const coord = getCoordinatorBot();
    if (coord) state.selectedBotId = coord.id;
  }
  renderLeftRail();
  renderHeaderContext();
  populateSelectOptions();
}

async function refreshGroupsAndRooms() {
  const [gRes, rRes] = await Promise.all([apiRequest("/v1/groups"), apiRequest("/v1/rooms")]);
  state.groups = gRes.groups || [];
  state.rooms = rRes.rooms || [];
  if (!state.selectedGroupId && state.groups.length > 0) {
    state.selectedGroupId = state.groups[0].id;
  }
  renderLeftRail();
  populateSelectOptions();
  renderHeaderContext();
}

async function refreshInbox() {
  const [appRes, draftRes, auditRes] = await Promise.all([
    apiRequest("/v1/approvals?status=pending"),
    apiRequest("/v1/drafts?status=pending"),
    apiRequest("/v1/audit?limit=40"),
  ]);
  state.approvals = appRes.approvals || [];
  state.drafts = draftRes.drafts || [];
  state.auditLog = auditRes.entries || [];

  const totalPending = state.approvals.length + state.drafts.length;
  const railBadge = $("inbox-badge");
  const tabBadge = $("tab-inbox-count");
  if (totalPending > 0) {
    railBadge.textContent = String(totalPending);
    railBadge.classList.remove("hidden");
    tabBadge.textContent = String(totalPending);
    tabBadge.classList.remove("hidden");
  } else {
    railBadge.classList.add("hidden");
    tabBadge.classList.add("hidden");
  }

  renderInboxView();
  if (state.selectionType === "bot") renderInlineApprovals();
}

async function refreshTasks() {
  const gid = $("select-board-group").value || state.selectedGroupId || "";
  const qs = gid ? `?group=${encodeURIComponent(gid)}` : "";
  const res = await apiRequest(`/v1/tasks${qs}`);
  state.tasks = res.tasks || [];
  renderKanbanBoard();
}

// ---- Left Rail & Header Rendering ----
function renderLeftRail() {
  const coord = getCoordinatorBot();
  $("chief-model-tag").textContent = coord ? coord.model.split("/").pop() : "";
  $("btn-nav-coordinator").classList.toggle(
    "active",
    state.selectionType === "bot" && coord && state.selectedBotId === coord.id && state.activeView === "chat",
  );
  $("btn-nav-inbox").classList.toggle("active", state.activeView === "inbox");

  // Groups & Rooms Tree
  const tree = $("groups-tree");
  clearEl(tree);

  const groupedRooms = new Map();
  const ungroupedRooms = [];
  for (const r of state.rooms) {
    if (r.group_id) {
      if (!groupedRooms.has(r.group_id)) groupedRooms.set(r.group_id, []);
      groupedRooms.get(r.group_id).push(r);
    } else {
      ungroupedRooms.push(r);
    }
  }

  if (state.groups.length === 0 && ungroupedRooms.length === 0) {
    tree.appendChild(el("div", { className: "rail-empty", text: "No groups or rooms yet" }));
  } else {
    for (const g of state.groups) {
      const rooms = groupedRooms.get(g.id) || [];
      const roomButtons = rooms.map((r) =>
        el(
          "button",
          {
            type: "button",
            className: `rail-item room-item ${state.selectionType === "room" && state.selectedRoomId === r.id ? "active" : ""}`,
            onClick: () => selectRoom(r.id),
          },
          [
            el("span", { className: "rail-item-main" }, [el("span", { text: `#${r.name}` })]),
            r.paused ? el("span", { className: "badge badge-amber", text: "paused" }) : null,
          ],
        ),
      );

      tree.appendChild(
        el("div", { className: "group-block" }, [
          el("div", { className: "group-row" }, [
            el("button", {
              type: "button",
              className: `group-name-btn ${state.selectedGroupId === g.id ? "active" : ""}`,
              text: g.name,
              title: g.description || g.name,
              onClick: () => selectGroup(g.id),
            }),
            el("button", {
              type: "button",
              className: "mini-action",
              text: "Board",
              title: `Open ${g.name} Task Board`,
              onClick: () => {
                selectGroup(g.id);
                switchView("board");
              },
            }),
          ]),
          ...roomButtons,
        ]),
      );
    }

    for (const r of ungroupedRooms) {
      tree.appendChild(
        el(
          "button",
          {
            type: "button",
            className: `rail-item ${state.selectionType === "room" && state.selectedRoomId === r.id ? "active" : ""}`,
            onClick: () => selectRoom(r.id),
          },
          [
            el("span", { className: "rail-item-main" }, [el("span", { text: `#${r.name}` })]),
            r.paused ? el("span", { className: "badge badge-amber", text: "paused" }) : null,
          ],
        ),
      );
    }
  }

  // Bots Roster
  const roster = $("bots-roster");
  clearEl(roster);
  if (state.bots.length === 0) {
    roster.appendChild(el("div", { className: "rail-empty", text: "No bots registered" }));
  } else {
    for (const b of state.bots) {
      const shortModel = (b.model || "").split("/").pop() || "model";
      roster.appendChild(
        el("div", { className: "bot-row" }, [
          el(
            "button",
            {
              type: "button",
              className: `rail-item ${state.selectionType === "bot" && state.selectedBotId === b.id ? "active" : ""}`,
              onClick: () => selectBot(b.id),
            },
            [
              el("span", { className: "rail-item-main" }, [
                el("span", { text: b.display_name || b.name }),
              ]),
              el("span", { className: "rail-meta", text: b.role }),
            ],
          ),
          el("button", {
            type: "button",
            className: "bot-model-btn",
            text: shortModel,
            title: `Switch model for ${b.name} (${b.model})`,
            onClick: () => openModelSwitcher("bot", b.id),
          }),
        ]),
      );
    }
  }
}

function renderHeaderContext() {
  const threadWrap = $("thread-switcher-wrap");
  if (state.selectionType === "room" && state.selectedRoomId) {
    const room = getRoomById(state.selectedRoomId);
    const group = room && room.group_id ? getGroupById(room.group_id) : null;
    $("context-title").textContent = room ? `#${room.name}` : "Room";
    $("context-subtitle").textContent = group ? `${group.name} · ${room.purpose || "Room channel"}` : (room && room.purpose) || "Multi-bot room";
    threadWrap.classList.add("hidden");
    const leadBot = room && room.lead_bot_id ? getBotById(room.lead_bot_id) : null;
    $("active-model-text").textContent = leadBot ? leadBot.model : "Room bulk";
    return;
  }

  const bot = getBotById(state.selectedBotId) || getCoordinatorBot();
  if (bot) {
    $("context-title").textContent = bot.display_name || bot.name;
    $("context-subtitle").textContent = `${bot.role} · @${bot.name}`;
    $("active-model-text").textContent = bot.model || "default";
    threadWrap.classList.remove("hidden");
    renderThreadSelector(bot.id);
  } else {
    $("context-title").textContent = "Flora";
    $("context-subtitle").textContent = "Workspace";
    $("active-model-text").textContent = "—";
    threadWrap.classList.add("hidden");
  }
}

function renderThreadSelector(botId) {
  const sel = $("select-active-thread");
  const threads = state.threadsByBot.get(botId) || [];
  clearEl(sel);
  for (const t of threads) {
    const label = t.title && t.title.trim() ? t.title : `Thread ${t.id.slice(0, 8)}`;
    sel.appendChild(el("option", { value: t.id, text: `${label} (${t.status})` }));
  }
  if (state.selectedThreadId) {
    sel.value = state.selectedThreadId;
  }
}

function populateSelectOptions() {
  const grpSelects = [$("select-board-group"), $("select-bb-group"), $("select-room-group")];
  for (const sel of grpSelects) {
    const prev = sel.value;
    clearEl(sel);
    if (sel.id === "select-room-group") {
      sel.appendChild(el("option", { value: "", text: "(Ungrouped)" }));
    }
    for (const g of state.groups) {
      sel.appendChild(el("option", { value: g.id, text: g.name }));
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (state.selectedGroupId && sel.id !== "select-room-group") {
      sel.value = state.selectedGroupId;
    }
  }

  const botSelects = [$("select-profile-bot"), $("select-task-assignee"), $("select-room-lead"), $("select-add-room-member")];
  for (const sel of botSelects) {
    const prev = sel.value;
    clearEl(sel);
    if (sel.id === "select-task-assignee" || sel.id === "select-room-lead") {
      sel.appendChild(el("option", { value: "", text: "(Unassigned)" }));
    }
    for (const b of state.bots) {
      sel.appendChild(el("option", { value: b.id, text: `${b.name} (${b.role})` }));
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (sel.id === "select-profile-bot" && state.selectedBotId) {
      sel.value = state.selectedBotId;
    }
  }

  const taskRoomSel = $("select-task-room");
  const prevRoom = taskRoomSel.value;
  clearEl(taskRoomSel);
  taskRoomSel.appendChild(el("option", { value: "", text: "(No room)" }));
  for (const r of state.rooms) {
    taskRoomSel.appendChild(el("option", { value: r.id, text: `#${r.name}` }));
  }
  if (prevRoom) taskRoomSel.value = prevRoom;
}

// ---- View Switching & Selection ----
function switchView(view) {
  state.activeView = view;
  for (const btn of document.querySelectorAll(".view-tab")) {
    btn.classList.toggle("active", btn.dataset.view === view);
  }
  $("view-chat").classList.toggle("hidden", view !== "chat");
  $("view-board").classList.toggle("hidden", view !== "board");
  $("view-blackboard").classList.toggle("hidden", view !== "blackboard");
  $("view-inbox").classList.toggle("hidden", view !== "inbox");

  renderLeftRail();

  if (!state.token) return;
  if (view === "board") refreshTasks().catch((e) => showToast(e.message, "error"));
  if (view === "blackboard") refreshBlackboardAndProfiles().catch((e) => showToast(e.message, "error"));
  if (view === "inbox") refreshInbox().catch((e) => showToast(e.message, "error"));
}

async function selectBot(botId) {
  state.selectionType = "bot";
  state.selectedBotId = botId;
  state.selectedRoomId = null;
  state.streamItems = [];
  state.liveAssistantDraft = null;
  $("room-toolbar").classList.add("hidden");
  $("room-mention-bar").classList.add("hidden");
  $("input-chat-message").placeholder = "Message bot... (Cmd/Ctrl+Enter to send)";
  $("select-profile-bot").value = botId;

  const threadsRes = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/threads`);
  let threads = (threadsRes.threads || []).filter((t) => !t.room_id);
  if (threads.length === 0) {
    const created = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/threads`, {
      method: "POST",
      body: { title: "Workspace DM" },
    });
    threads = [created];
  }
  state.threadsByBot.set(botId, threads);
  state.selectedThreadId = threads[0].id;

  renderLeftRail();
  renderHeaderContext();
  await loadThreadMessages(state.selectedThreadId);
  connectThreadStream(state.selectedThreadId);
  if (state.activeView !== "chat") switchView("chat");
}

async function selectRoom(roomId) {
  state.selectionType = "room";
  state.selectedRoomId = roomId;
  state.selectedThreadId = null;
  state.streamItems = [];
  state.liveAssistantDraft = null;

  const room = getRoomById(roomId);
  if (room && room.group_id) state.selectedGroupId = room.group_id;

  const detail = await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}`);
  state.roomDetails.set(roomId, detail);

  renderLeftRail();
  renderHeaderContext();
  renderRoomToolbar(detail);
  await loadRoomMessages(roomId);
  connectRoomStream(roomId);
  if (state.activeView !== "chat") switchView("chat");
}

function selectGroup(groupId) {
  state.selectedGroupId = groupId;
  $("select-board-group").value = groupId;
  $("select-bb-group").value = groupId;
  renderLeftRail();
  if (state.activeView === "board") refreshTasks().catch((e) => showToast(e.message, "error"));
  if (state.activeView === "blackboard") loadBlackboardDocs().catch((e) => showToast(e.message, "error"));
}

// ---- Thread & Room Stream Rendering ----
async function loadThreadMessages(threadId) {
  const [msgRes, botThreads] = await Promise.all([
    apiRequest(`/v1/threads/${encodeURIComponent(threadId)}/messages?limit=200`),
    apiRequest(`/v1/bots/${encodeURIComponent(state.selectedBotId)}/threads`),
  ]);
  const threads = (botThreads.threads || []).filter((t) => !t.room_id);
  state.threadsByBot.set(state.selectedBotId, threads);
  const activeThread = threads.find((t) => t.id === threadId);

  state.messages = msgRes.messages || [];
  state.streamItems = [];
  state.liveAssistantDraft = null;
  state.isTurnRunning = activeThread ? activeThread.status === "running" : false;

  renderThreadSelector(state.selectedBotId);
  renderHandoffTray(activeThread);
  renderInlineApprovals();
  renderMessageStream();
  updateTurnControls();
}

async function loadRoomMessages(roomId) {
  const res = await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}/messages?limit=120`);
  state.messages = res.messages || [];
  state.streamItems = [];
  state.liveAssistantDraft = null;
  state.isTurnRunning = false;
  $("stream-handoff-tray").classList.add("hidden");
  $("stream-approvals-tray").classList.add("hidden");
  renderMessageStream();
  updateTurnControls();
}

function renderRoomToolbar(detail) {
  const room = detail.room;
  const members = detail.members || [];
  $("room-toolbar").classList.remove("hidden");
  $("room-purpose-text").textContent = room.purpose || "Multi-bot collaboration room";
  $("btn-pause-room").textContent = room.paused ? "Resume Room" : "Pause Room";

  const chips = $("room-members-bar");
  const mentionBar = $("room-mention-bar");
  clearEl(chips);
  clearEl(mentionBar);

  if (members.length > 0) {
    mentionBar.classList.remove("hidden");
    mentionBar.appendChild(el("span", { className: "inline-label", text: "Mention:" }));
  } else {
    mentionBar.classList.add("hidden");
  }

  for (const m of members) {
    const bot = getBotById(m.bot_id);
    const bName = bot ? bot.name : m.bot_id;
    chips.appendChild(el("span", { className: "member-tag", text: `@${bName} (${m.role})` }));
    mentionBar.appendChild(
      el("button", {
        type: "button",
        className: "mention-chip",
        text: `@${bName}`,
        onClick: () => insertMention(bName),
      }),
    );
  }
  $("input-chat-message").placeholder = `Message #${room.name} (use @bot to wake members, Cmd/Ctrl+Enter to send)`;
}

function insertMention(botName) {
  const ta = $("input-chat-message");
  const val = ta.value;
  const pos = ta.selectionStart ?? val.length;
  const before = val.slice(0, pos);
  const after = val.slice(pos);
  const needsSpace = before.length > 0 && !/\s$/.test(before);
  const snippet = `${needsSpace ? " " : ""}@${botName} `;
  ta.value = before + snippet + after;
  ta.focus();
  const nextPos = before.length + snippet.length;
  ta.setSelectionRange(nextPos, nextPos);
  $("mention-suggestions").classList.add("hidden");
}

function connectThreadStream(threadId) {
  if (state.streamSseAbort) state.streamSseAbort.abort();
  if (!state.token || !threadId) return;
  const ac = new AbortController();
  state.streamSseAbort = ac;

  const run = async () => {
    try {
      await connectSSE(
        `/v1/threads/${encodeURIComponent(threadId)}/stream`,
        ({ event, data }) => handleThreadStreamEvent(threadId, event, data),
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) console.warn("Thread SSE ended:", err);
    }
  };
  run();
}

function handleThreadStreamEvent(threadId, event, data) {
  if (state.selectedThreadId !== threadId) return;
  if (event === "ready") return;

  if (event === "text_delta" || event === "reasoning_delta") {
    state.isTurnRunning = true;
    if (!state.liveAssistantDraft) {
      state.liveAssistantDraft = { text: "", reasoning: "" };
    }
    if (event === "text_delta") {
      state.liveAssistantDraft.text += (data && data.text) || "";
    } else {
      state.liveAssistantDraft.reasoning += (data && data.text) || "";
    }
    renderMessageStream();
    updateTurnControls();
  } else if (event === "tool_call") {
    state.isTurnRunning = true;
    state.streamItems.push({
      kind: "tool_call",
      name: (data && data.name) || "tool",
      detail: (data && data.arguments_json) || "",
    });
    renderMessageStream();
  } else if (event === "tool_result") {
    state.streamItems.push({
      kind: "tool_result",
      name: (data && data.name) || "tool",
      detail: (data && data.content) || "",
      isError: Boolean(data && data.is_error),
    });
    renderMessageStream();
  } else if (event === "approval_required") {
    const aid = data && (data.approval_id || data.id);
    if (aid && !state.approvals.some((a) => a.id === aid)) {
      state.approvals.unshift({
        id: aid,
        bot_id: data.bot_id || state.selectedBotId,
        thread_id: data.thread_id || threadId,
        room_id: data.room_id || null,
        tool_name: data.tool_name || "tool",
        action_summary: data.summary || data.action_summary || "",
        args_json: data.args_json || "{}",
        risk_tier: "ask",
        status: "pending",
      });
    }
    renderInlineApprovals();
    refreshInbox();
  } else if (event === "approval_resolved") {
    refreshInbox();
    renderInlineApprovals();
  } else if (event === "handoff_required") {
    state.isTurnRunning = false;
    renderHandoffTray({ status: "handoff_required", handoff_note: (data && data.note) || "" });
    updateTurnControls();
  } else if (event === "done") {
    state.isTurnRunning = false;
    loadThreadMessages(threadId);
    refreshStats();
  } else if (event === "error") {
    state.isTurnRunning = false;
    state.streamItems.push({
      kind: "error",
      name: "Turn Error",
      detail: (data && data.message) || "Unknown error",
    });
    renderMessageStream();
    updateTurnControls();
  }
}

function connectRoomStream(roomId) {
  if (state.streamSseAbort) state.streamSseAbort.abort();
  if (!state.token || !roomId) return;
  const ac = new AbortController();
  state.streamSseAbort = ac;

  const run = async () => {
    try {
      await connectSSE(
        `/v1/rooms/${encodeURIComponent(roomId)}/stream`,
        ({ event, data }) => {
          if (state.selectedRoomId !== roomId || event === "ready") return;
          const evType = (data && data.event_type) || event;
          if (evType === "room_message") {
            loadRoomMessages(roomId);
          } else if (evType === "room_paused" || evType === "room_resumed" || evType === "room_member_added") {
            apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}`).then((detail) => {
              state.roomDetails.set(roomId, detail);
              renderRoomToolbar(detail);
            });
          } else if (evType === "error") {
            const msg = (data && data.payload && data.payload.message) || "Room turn error";
            showToast(msg, "error");
          }
        },
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) console.warn("Room SSE ended:", err);
    }
  };
  run();
}

function renderMessageStream() {
  const container = $("stream-messages");
  const stickBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 90;
  clearEl(container);

  if (state.messages.length === 0 && state.streamItems.length === 0 && !state.liveAssistantDraft) {
    container.appendChild(
      el("div", { className: "empty-state" }, [
        el("h3", { text: state.selectionType === "room" ? "Room channel ready" : "Start a conversation" }),
        el("p", {
          text: state.selectionType === "room"
            ? "Post a message and @mention a bot member to trigger coordinated room work."
            : "Send a message below to run a turn with live streaming reasoning, tool calls, and approvals.",
        }),
      ]),
    );
    return;
  }

  for (const m of state.messages) {
    const roleClass = m.role === "user" ? "user" : m.role === "tool" ? "tool" : m.role === "system" ? "system" : "assistant";
    const senderBot = m.sender_bot_id ? getBotById(m.sender_bot_id) : null;
    const senderLabel = m.role === "user"
      ? "You"
      : senderBot
        ? `${senderBot.display_name || senderBot.name} (@${senderBot.name})`
        : m.sender_type === "tool"
          ? "Tool Result"
          : m.sender_type || "System";

    if (m.role === "tool") {
      container.appendChild(
        el("div", { className: "msg-row tool" }, [
          el("div", { className: "tool-event-card" }, [
            el("div", { className: "tool-event-head" }, [
              el("span", { className: "tool-name", text: m.tool_call_id ? `tool:${m.tool_call_id}` : "tool" }),
              el("span", { className: "muted-note", text: m.created_at || "" }),
            ]),
            el("pre", { className: "tool-body-pre", text: m.content || "" }),
          ]),
        ]),
      );
      continue;
    }

    const rowChildren = [
      el("div", { className: "msg-meta" }, [
        el("span", { className: "msg-sender", text: senderLabel }),
        m.model_used ? el("span", { className: "badge", text: m.model_used }) : null,
      ]),
    ];

    if (m.reasoning_content) {
      rowChildren.push(
        el("details", { className: "msg-reasoning" }, [
          el("summary", { text: "Reasoning trace" }),
          el("div", { className: "msg-reasoning-body", text: m.reasoning_content }),
        ]),
      );
    }

    if (m.content) {
      rowChildren.push(el("div", { className: "msg-bubble", text: m.content }));
    }

    if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      for (const tc of m.tool_calls) {
        rowChildren.push(
          el("div", { className: "tool-event-card" }, [
            el("div", { className: "tool-event-head" }, [
              el("span", { className: "tool-name", text: `call ${tc.name || "tool"}` }),
            ]),
            el("pre", { className: "tool-body-pre", text: tc.arguments_json || JSON.stringify(tc) }),
          ]),
        );
      }
    }

    container.appendChild(el("div", { className: `msg-row ${roleClass}` }, rowChildren));
  }

  for (const item of state.streamItems) {
    if (item.kind === "error") {
      container.appendChild(
        el("div", { className: "msg-row error" }, [
          el("div", { className: "msg-bubble", text: `${item.name}: ${item.detail}` }),
        ]),
      );
    } else {
      container.appendChild(
        el("div", { className: "msg-row tool" }, [
          el("div", { className: "tool-event-card" }, [
            el("div", { className: "tool-event-head" }, [
              el("span", { className: "tool-name", text: `${item.kind === "tool_call" ? "call" : "result"} ${item.name}` }),
              item.isError ? el("span", { className: "badge badge-danger", text: "error" }) : null,
            ]),
            el("pre", { className: "tool-body-pre", text: item.detail }),
          ]),
        ]),
      );
    }
  }

  if (state.liveAssistantDraft) {
    const draftChildren = [
      el("div", { className: "msg-meta" }, [
        el("span", { className: "msg-sender", text: "Streaming..." }),
      ]),
    ];
    if (state.liveAssistantDraft.reasoning) {
      draftChildren.push(
        el("details", { className: "msg-reasoning", attrs: { open: "true" } }, [
          el("summary", { text: "Live reasoning" }),
          el("div", { className: "msg-reasoning-body", text: state.liveAssistantDraft.reasoning }),
        ]),
      );
    }
    if (state.liveAssistantDraft.text) {
      draftChildren.push(el("div", { className: "msg-bubble", text: state.liveAssistantDraft.text }));
    }
    container.appendChild(el("div", { className: "msg-row assistant" }, draftChildren));
  }

  if (stickBottom) {
    container.scrollTop = container.scrollHeight;
  }
}

function renderInlineApprovals() {
  const tray = $("stream-approvals-tray");
  clearEl(tray);
  const matching = state.approvals.filter(
    (a) => a.status === "pending" && (!state.selectedThreadId || a.thread_id === state.selectedThreadId),
  );
  if (matching.length === 0) {
    tray.classList.add("hidden");
    return;
  }
  tray.classList.remove("hidden");
  for (const a of matching) {
    tray.appendChild(
      el("div", { className: "approval-inline-item" }, [
        el("div", { className: "approval-inline-info" }, [
          el("strong", { text: `Approval Required: ${a.tool_name}` }),
          el("span", { className: "muted-note", text: a.action_summary || a.args_json || "" }),
        ]),
        el("div", { className: "approval-inline-actions" }, [
          el("button", { type: "button", className: "btn btn-primary btn-sm", text: "Approve Once", onClick: () => resolveApproval(a.id, true, "once") }),
          el("button", { type: "button", className: "btn btn-sm", text: "Approve Thread", onClick: () => resolveApproval(a.id, true, "thread") }),
          el("button", { type: "button", className: "btn btn-sm", text: "Approve Bot", onClick: () => resolveApproval(a.id, true, "bot") }),
          el("button", { type: "button", className: "btn btn-danger btn-sm", text: "Deny", onClick: () => resolveApproval(a.id, false, "once") }),
        ]),
      ]),
    );
  }
}

function renderHandoffTray(thread) {
  const tray = $("stream-handoff-tray");
  if (thread && thread.status === "handoff_required") {
    tray.classList.remove("hidden");
    $("handoff-note-text").textContent = thread.handoff_note || "Bot paused and requested human handoff.";
  } else {
    tray.classList.add("hidden");
  }
}

function updateTurnControls() {
  $("btn-cancel-turn").classList.toggle("hidden", !state.isTurnRunning || state.selectionType !== "bot");
  $("composer-status-text").textContent = state.isTurnRunning ? "Turn running..." : "";
}

// ---- Kanban Task Board ----
function renderKanbanBoard() {
  const board = $("kanban-board");
  clearEl(board);

  for (const col of KANBAN_COLUMNS) {
    const colTasks = state.tasks.filter((t) => normalizeTaskColumnKey(t.status) === col.key);
    const cards = colTasks.map((t) => {
      const assignee = t.assignee_bot_id ? getBotById(t.assignee_bot_id) : null;
      const depsCount = Array.isArray(t.depends_on) ? t.depends_on.length : 0;

      const actions = [];
      if (col.next) {
        actions.push(
          el("button", {
            type: "button",
            className: "btn btn-primary btn-sm",
            text: `${col.nextLabel} ->`,
            onClick: () => advanceTaskStatus(t.id, col.next),
          }),
        );
      }
      if (col.key !== "blocked" && col.key !== "done") {
        actions.push(
          el("button", {
            type: "button",
            className: "btn btn-ghost btn-sm",
            text: "Block",
            onClick: () => advanceTaskStatus(t.id, "blocked"),
          }),
        );
      }

      return el("article", { className: "task-card" }, [
        el("div", { className: "task-card-title", text: t.title }),
        t.description ? el("div", { className: "task-card-desc", text: t.description }) : null,
        el("div", { className: "task-card-meta" }, [
          assignee ? el("span", { text: `@${assignee.name}` }) : el("span", { text: "unassigned" }),
          depsCount > 0 ? el("span", { text: `deps:${depsCount}` }) : null,
          t.git_branch ? el("span", { text: t.git_branch }) : null,
        ]),
        actions.length > 0 ? el("div", { className: "task-card-actions" }, actions) : null,
      ]);
    });

    board.appendChild(
      el("section", { className: "kanban-col" }, [
        el("div", { className: "kanban-col-header" }, [
          el("span", { text: col.label }),
          el("span", { className: "kanban-col-count", text: String(colTasks.length) }),
        ]),
        el("div", { className: "kanban-col-cards" }, cards),
      ]),
    );
  }
}

async function advanceTaskStatus(taskId, nextStatus) {
  try {
    await apiRequest(`/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: { status: nextStatus },
    });
    await refreshTasks();
    showToast(`Task updated to ${nextStatus}`);
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---- Blackboard, USER.md, Bot Profile & Skills ----
async function refreshBlackboardAndProfiles() {
  await Promise.all([loadBlackboardDocs(), loadUserMemory(), loadBotProfile(), loadBotSkills()]);
}

async function loadBlackboardDocs() {
  const gid = $("select-bb-group").value || state.selectedGroupId;
  const listEl = $("bb-docs-list");
  clearEl(listEl);
  if (!gid) {
    $("bb-doc-meta").classList.add("hidden");
    $("textarea-bb-content").value = "";
    return;
  }

  const res = await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard`);
  state.bbDocs = res.docs || [];

  for (const d of state.bbDocs) {
    listEl.appendChild(
      el(
        "button",
        {
          type: "button",
          className: `doc-tab ${state.selectedBbDoc === d.name ? "active" : ""}`,
          onClick: () => selectBlackboardDoc(gid, d.name),
        },
        [
          el("span", { text: d.name }),
          d.locked ? el("span", { className: "badge badge-amber", text: "locked" }) : null,
        ],
      ),
    );
  }

  if (state.bbDocs.length > 0) {
    const target = state.bbDocs.some((d) => d.name === state.selectedBbDoc)
      ? state.selectedBbDoc
      : state.bbDocs[0].name;
    await selectBlackboardDoc(gid, target);
  } else {
    state.selectedBbDoc = null;
    state.bbCurrentDoc = null;
    $("bb-doc-meta").classList.add("hidden");
    $("textarea-bb-content").value = "";
  }
}

async function selectBlackboardDoc(groupId, docName) {
  state.selectedBbDoc = docName;
  const doc = await apiRequest(
    `/v1/groups/${encodeURIComponent(groupId)}/blackboard/${encodeURIComponent(docName)}`,
  );
  state.bbCurrentDoc = doc;
  $("bb-doc-meta").classList.remove("hidden");
  $("bb-doc-title").textContent = doc.name;
  const lockBadge = $("bb-doc-lock-badge");
  lockBadge.className = doc.locked ? "badge badge-amber" : "badge badge-sage";
  lockBadge.textContent = doc.locked ? "Locked (Human Spec)" : "Writable";
  $("btn-toggle-bb-lock").textContent = doc.locked ? "Unlock" : "Lock";
  $("bb-doc-version").textContent = `v${doc.version || 1}${doc.updated_by ? ` · ${doc.updated_by}` : ""}`;
  $("textarea-bb-content").value = doc.content || "";

  for (const tab of $("bb-docs-list").querySelectorAll(".doc-tab")) {
    tab.classList.toggle("active", tab.firstChild && tab.firstChild.textContent === docName);
  }
}

async function loadUserMemory() {
  const res = await apiRequest("/v1/memory/user");
  $("textarea-user-md").value = res.content || "";
}

async function loadBotProfile() {
  const botId = $("select-profile-bot").value || state.selectedBotId;
  if (!botId) return;
  const res = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/profile`);
  $("textarea-bot-soul").value = res.soul || "";
  $("textarea-bot-memory").value = res.memory || "";
}

async function loadBotSkills() {
  const botId = $("select-profile-bot").value || state.selectedBotId;
  const list = $("bot-skills-list");
  clearEl(list);
  if (!botId) return;

  const res = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/skills`);
  state.skills = res.skills || [];
  if (state.skills.length === 0) {
    list.appendChild(el("p", { className: "muted-note", text: "No distilled skills yet for this bot." }));
    return;
  }

  for (const sk of state.skills) {
    const slug = skillSlugFromSummary(sk);
    list.appendChild(
      el("div", { className: "list-card" }, [
        el("div", { className: "list-card-head" }, [
          el("strong", { text: sk.name }),
          el("button", {
            type: "button",
            className: "btn btn-ghost btn-sm",
            text: "Archive",
            onClick: () => archiveBotSkill(botId, slug),
          }),
        ]),
        sk.description ? el("p", { className: "muted-note", text: sk.description }) : null,
        el("code", { className: "muted-note", text: sk.path }),
      ]),
    );
  }
}

async function archiveBotSkill(botId, slug) {
  try {
    await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/skills/${encodeURIComponent(slug)}/archive`, {
      method: "POST",
    });
    showToast(`Archived skill '${slug}'`);
    await loadBotSkills();
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---- Approvals, Drafts & Audit Inbox ----
function renderInboxView() {
  const appList = $("inbox-approvals-list");
  clearEl(appList);
  if (state.approvals.length === 0) {
    appList.appendChild(el("p", { className: "muted-note", text: "No pending approvals." }));
  } else {
    for (const a of state.approvals) {
      appList.appendChild(
        el("div", { className: "list-card" }, [
          el("div", { className: "list-card-head" }, [
            el("strong", { text: a.tool_name }),
            el("span", { className: "badge badge-amber", text: a.risk_tier || "ask" }),
          ]),
          el("p", { className: "muted-note", text: a.action_summary || a.args_json }),
          el("div", { className: "list-card-actions" }, [
            el("button", { type: "button", className: "btn btn-primary btn-sm", text: "Approve Once", onClick: () => resolveApproval(a.id, true, "once") }),
            el("button", { type: "button", className: "btn btn-sm", text: "Approve Thread", onClick: () => resolveApproval(a.id, true, "thread") }),
            el("button", { type: "button", className: "btn btn-sm", text: "Approve Bot", onClick: () => resolveApproval(a.id, true, "bot") }),
            el("button", { type: "button", className: "btn btn-danger btn-sm", text: "Deny", onClick: () => resolveApproval(a.id, false, "once") }),
          ]),
        ]),
      );
    }
  }

  const draftList = $("inbox-drafts-list");
  clearEl(draftList);
  if (state.drafts.length === 0) {
    draftList.appendChild(el("p", { className: "muted-note", text: "No pending drafts." }));
  } else {
    for (const d of state.drafts) {
      draftList.appendChild(
        el("div", { className: "list-card" }, [
          el("div", { className: "list-card-head" }, [
            el("strong", { text: d.title || d.kind }),
            el("span", { className: "badge badge-sage", text: d.kind }),
          ]),
          el("pre", { className: "tool-body-pre", text: d.body || d.action_payload_json || "" }),
          el("div", { className: "list-card-actions" }, [
            el("button", { type: "button", className: "btn btn-primary btn-sm", text: "Execute", onClick: () => executeDraft(d.id) }),
            el("button", { type: "button", className: "btn btn-danger btn-sm", text: "Discard", onClick: () => discardDraft(d.id) }),
          ]),
        ]),
      );
    }
  }

  const auditList = $("inbox-audit-list");
  clearEl(auditList);
  if (state.auditLog.length === 0) {
    auditList.appendChild(el("p", { className: "muted-note", text: "No audit entries recorded." }));
  } else {
    for (const row of state.auditLog) {
      auditList.appendChild(
        el("div", { className: "list-card" }, [
          el("div", { className: "list-card-head" }, [
            el("strong", { text: row.event_type }),
            el("span", { className: "muted-note", text: `${row.actor} · ${row.created_at}` }),
          ]),
          el("pre", { className: "tool-body-pre", text: row.detail_json || "{}" }),
        ]),
      );
    }
  }
}

async function resolveApproval(approvalId, approved, scope) {
  try {
    await apiRequest(`/v1/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: "POST",
      body: { approved, scope },
    });
    showToast(approved ? `Approved (${scope})` : "Denied action");
    await refreshInbox();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function executeDraft(draftId) {
  try {
    await apiRequest(`/v1/drafts/${encodeURIComponent(draftId)}/execute`, { method: "POST" });
    showToast("Draft marked executed");
    await refreshInbox();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function discardDraft(draftId) {
  try {
    await apiRequest(`/v1/drafts/${encodeURIComponent(draftId)}`, { method: "DELETE" });
    showToast("Draft discarded");
    await refreshInbox();
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---- Modals ----
function openModal(modalId) {
  $("modal-backdrop").classList.remove("hidden");
  for (const card of document.querySelectorAll(".modal-card")) {
    card.classList.toggle("hidden", card.id !== modalId);
  }
}

function closeModals() {
  $("modal-backdrop").classList.add("hidden");
  for (const card of document.querySelectorAll(".modal-card")) {
    card.classList.add("hidden");
  }
}

function openModelSwitcher(defaultScope = "bot", defaultTargetId = null) {
  const scopeSel = $("select-model-scope");
  scopeSel.value = defaultScope;
  syncModelScopeTargets(defaultTargetId);
  openModal("modal-model-switcher");
}

function syncModelScopeTargets(preferredId = null) {
  const scope = $("select-model-scope").value;
  const group = $("model-scope-target-group");
  const targetSel = $("select-model-target");
  const label = $("label-model-target");
  clearEl(targetSel);

  if (scope === "all") {
    group.classList.add("hidden");
    return;
  }
  group.classList.remove("hidden");

  if (scope === "bot") {
    label.textContent = "Bot";
    for (const b of state.bots) {
      targetSel.appendChild(el("option", { value: b.id, text: `${b.name} (${b.model})` }));
    }
    if (preferredId) targetSel.value = preferredId;
    else if (state.selectedBotId) targetSel.value = state.selectedBotId;
    const selected = getBotById(targetSel.value);
    if (selected) $("input-model-value").value = selected.model || "";
  } else if (scope === "room") {
    label.textContent = "Room";
    for (const r of state.rooms) {
      targetSel.appendChild(el("option", { value: r.id, text: `#${r.name}` }));
    }
    if (preferredId) targetSel.value = preferredId;
    else if (state.selectedRoomId) targetSel.value = state.selectedRoomId;
  } else if (scope === "role") {
    label.textContent = "Role";
    for (const role of ["coordinator", "lead", "implementer", "reviewer", "tester", "researcher", "observer"]) {
      targetSel.appendChild(el("option", { value: role, text: role }));
    }
  }
}

async function openStandupModal() {
  try {
    const path = state.selectedGroupId
      ? `/v1/groups/${encodeURIComponent(state.selectedGroupId)}/standup`
      : "/v1/standup";
    const rep = await apiRequest(path);
    const metrics = $("standup-stats-row");
    clearEl(metrics);
    metrics.appendChild(el("span", { className: "badge badge-sage", text: `Done: ${rep.tasks_done}` }));
    metrics.appendChild(el("span", { className: "badge", text: `In Progress: ${rep.tasks_in_progress}` }));
    metrics.appendChild(el("span", { className: "badge badge-amber", text: `Blocked: ${rep.tasks_blocked}` }));
    metrics.appendChild(el("span", { className: "badge", text: `Cache: ${Number(rep.cache_hit_pct || 0).toFixed(1)}%` }));
    metrics.appendChild(el("span", { className: "badge", text: `Cost: $${Number(rep.estimated_usd || 0).toFixed(4)}` }));
    $("standup-markdown").textContent = rep.markdown || "";
    openModal("modal-standup");
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---- Bootstrap & Connection ----
async function connectAndHydrate() {
  $("input-daemon-url").value = state.baseUrl;
  $("input-daemon-token").value = state.token;

  try {
    await fetch(`${state.baseUrl}/v1/health`);
  } catch {
    setConnectionStatus("offline", "Daemon unreachable");
    return;
  }

  if (!state.token) {
    state.authRequired = true;
    setConnectionStatus("auth", "Token required");
    $("auth-gate-banner").classList.remove("hidden");
    return;
  }

  try {
    await Promise.all([refreshBots(), refreshGroupsAndRooms(), refreshStats(), refreshInbox(), refreshModels()]);
    state.connected = true;
    state.authRequired = false;
    setConnectionStatus("connected", "Connected");
    $("auth-gate-banner").classList.add("hidden");
    startGlobalSSE();

    const coord = getCoordinatorBot();
    if (coord && !state.selectedThreadId && !state.selectedRoomId) {
      await selectBot(coord.id);
    }
  } catch (err) {
    showToast(err.message, "error");
  }
}

function setupEventListeners() {
  $("btn-theme-toggle").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  $("btn-open-rail").addEventListener("click", () => $("nav-rail").classList.add("open"));
  $("btn-close-rail").addEventListener("click", () => $("nav-rail").classList.remove("open"));

  // Connection Popover
  $("btn-connection-settings").addEventListener("click", () => {
    const pop = $("connection-popover");
    const open = pop.classList.toggle("hidden");
    $("btn-connection-settings").setAttribute("aria-expanded", String(!open));
  });

  $("btn-save-connection").addEventListener("click", async () => {
    const url = ($("input-daemon-url").value || window.location.origin).trim().replace(/\/+$/, "");
    const tok = ($("input-daemon-token").value || "").trim();
    state.baseUrl = url;
    state.token = tok;
    localStorage.setItem(STORAGE_KEYS.baseUrl, url);
    localStorage.setItem(STORAGE_KEYS.token, tok);
    $("connection-popover").classList.add("hidden");
    await connectAndHydrate();
  });

  $("btn-clear-connection").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEYS.token);
    state.token = "";
    $("input-daemon-token").value = "";
    setConnectionStatus("auth", "Token cleared");
    $("auth-gate-banner").classList.remove("hidden");
  });

  $("form-quick-auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tok = $("input-quick-token").value.trim();
    if (!tok) return;
    state.token = tok;
    localStorage.setItem(STORAGE_KEYS.token, tok);
    $("input-daemon-token").value = tok;
    await connectAndHydrate();
  });

  // Primary Rail Navigation
  $("btn-nav-coordinator").addEventListener("click", async () => {
    const coord = getCoordinatorBot();
    if (coord) await selectBot(coord.id);
  });

  $("btn-nav-inbox").addEventListener("click", () => switchView("inbox"));

  for (const tab of document.querySelectorAll(".view-tab")) {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  }

  // Thread Switcher & New Thread
  $("select-active-thread").addEventListener("change", async (e) => {
    state.selectedThreadId = e.target.value;
    await loadThreadMessages(state.selectedThreadId);
    connectThreadStream(state.selectedThreadId);
  });

  $("btn-new-thread").addEventListener("click", async () => {
    if (!state.selectedBotId) return;
    try {
      const created = await apiRequest(`/v1/bots/${encodeURIComponent(state.selectedBotId)}/threads`, {
        method: "POST",
        body: { title: `Thread ${new Date().toLocaleTimeString()}` },
      });
      await selectBot(state.selectedBotId);
      state.selectedThreadId = created.id;
      renderThreadSelector(state.selectedBotId);
      await loadThreadMessages(created.id);
      connectThreadStream(created.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Chat / Room Composer + @mention autocomplete
  const composerInput = $("input-chat-message");
  composerInput.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      $("form-chat-composer").requestSubmit();
    }
  });

  composerInput.addEventListener("input", () => {
    const box = $("mention-suggestions");
    if (state.selectionType !== "room" || !state.selectedRoomId) {
      box.classList.add("hidden");
      return;
    }
    const pos = composerInput.selectionStart ?? composerInput.value.length;
    const prefix = composerInput.value.slice(0, pos);
    const match = prefix.match(/(?:^|\s)@([A-Za-z0-9_-]*)$/);
    if (!match) {
      box.classList.add("hidden");
      return;
    }
    const needle = match[1].toLowerCase();
    const detail = state.roomDetails.get(state.selectedRoomId);
    const members = (detail && detail.members) || [];
    const matches = members
      .map((m) => getBotById(m.bot_id))
      .filter((b) => b && b.name.toLowerCase().startsWith(needle));

    clearEl(box);
    if (matches.length === 0) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    for (const b of matches) {
      box.appendChild(
        el("button", {
          type: "button",
          className: "mention-option",
          text: `@${b.name}`,
          onClick: () => {
            const beforeAt = prefix.slice(0, prefix.length - needle.length - 1);
            const after = composerInput.value.slice(pos);
            composerInput.value = `${beforeAt}@${b.name} ${after}`;
            box.classList.add("hidden");
            composerInput.focus();
          },
        }),
      );
    }
  });

  $("form-chat-composer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = composerInput.value.trim();
    if (!content) return;

    try {
      if (state.selectionType === "room" && state.selectedRoomId) {
        composerInput.value = "";
        await apiRequest(`/v1/rooms/${encodeURIComponent(state.selectedRoomId)}/messages`, {
          method: "POST",
          body: { content },
        });
        await loadRoomMessages(state.selectedRoomId);
      } else if (state.selectedThreadId) {
        const modelVal = $("select-turn-model").value.trim();
        const body = modelVal ? { content, model: modelVal } : { content };
        composerInput.value = "";
        state.streamItems = [];
        state.liveAssistantDraft = null;
        state.isTurnRunning = true;
        updateTurnControls();
        await apiRequest(`/v1/threads/${encodeURIComponent(state.selectedThreadId)}/messages`, {
          method: "POST",
          body,
        });
        await loadThreadMessages(state.selectedThreadId);
      }
    } catch (err) {
      state.isTurnRunning = false;
      updateTurnControls();
      showToast(err.message, "error");
    }
  });

  $("btn-cancel-turn").addEventListener("click", async () => {
    if (!state.selectedThreadId) return;
    try {
      await apiRequest(`/v1/threads/${encodeURIComponent(state.selectedThreadId)}/cancel`, { method: "POST" });
      showToast("Cancellation requested", "warn");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-handoff-resume").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.selectedThreadId) return;
    const note = $("input-handoff-note").value.trim();
    try {
      await apiRequest(`/v1/threads/${encodeURIComponent(state.selectedThreadId)}/resume`, {
        method: "POST",
        body: note ? { note } : {},
      });
      $("input-handoff-note").value = "";
      $("stream-handoff-tray").classList.add("hidden");
      state.isTurnRunning = true;
      updateTurnControls();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Room Controls
  $("btn-add-room-member").addEventListener("click", async () => {
    if (!state.selectedRoomId) return;
    const botId = $("select-add-room-member").value;
    if (!botId) return;
    try {
      await apiRequest(`/v1/rooms/${encodeURIComponent(state.selectedRoomId)}/members`, {
        method: "POST",
        body: { bot: botId },
      });
      const detail = await apiRequest(`/v1/rooms/${encodeURIComponent(state.selectedRoomId)}`);
      state.roomDetails.set(state.selectedRoomId, detail);
      renderRoomToolbar(detail);
      showToast("Member added to room");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-pause-room").addEventListener("click", async () => {
    if (!state.selectedRoomId) return;
    const detail = state.roomDetails.get(state.selectedRoomId);
    const nextPaused = !(detail && detail.room && detail.room.paused);
    try {
      await apiRequest(`/v1/rooms/${encodeURIComponent(state.selectedRoomId)}/pause`, {
        method: "POST",
        body: { paused: nextPaused },
      });
      const updated = await apiRequest(`/v1/rooms/${encodeURIComponent(state.selectedRoomId)}`);
      state.roomDetails.set(state.selectedRoomId, updated);
      renderRoomToolbar(updated);
      await refreshGroupsAndRooms();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Kanban Task Board
  $("select-board-group").addEventListener("change", () => refreshTasks());
  $("btn-refresh-board").addEventListener("click", () => refreshTasks());
  $("btn-toggle-new-task").addEventListener("click", () => $("form-new-task").classList.toggle("hidden"));
  $("btn-cancel-new-task").addEventListener("click", () => $("form-new-task").classList.add("hidden"));

  $("form-new-task").addEventListener("submit", async (e) => {
    e.preventDefault();
    const group = $("select-board-group").value || state.selectedGroupId;
    if (!group) {
      showToast("Create or select a Room Group first", "warn");
      return;
    }
    const payload = {
      group,
      title: $("input-task-title").value.trim(),
      description: $("input-task-desc").value.trim(),
      status: $("select-task-status").value,
    };
    const assignee = $("select-task-assignee").value;
    const room = $("select-task-room").value;
    if (assignee) payload.assignee = assignee;
    if (room) payload.room = room;

    try {
      await apiRequest("/v1/tasks", { method: "POST", body: payload });
      $("input-task-title").value = "";
      $("input-task-desc").value = "";
      $("form-new-task").classList.add("hidden");
      await refreshTasks();
      showToast("Task created");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Blackboard & Profiles
  $("select-bb-group").addEventListener("change", () => loadBlackboardDocs());
  $("select-profile-bot").addEventListener("change", () => {
    loadBotProfile();
    loadBotSkills();
  });
  $("btn-refresh-skills").addEventListener("click", () => loadBotSkills());

  $("form-new-bb-doc").addEventListener("submit", async (e) => {
    e.preventDefault();
    const gid = $("select-bb-group").value;
    const docName = $("input-new-bb-name").value.trim();
    if (!gid || !docName) return;
    try {
      await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(docName)}`, {
        method: "PUT",
        body: { content: `# ${docName}\n\n`, actor: "user" },
      });
      $("input-new-bb-name").value = "";
      state.selectedBbDoc = docName;
      await loadBlackboardDocs();
      showToast(`Created ${docName}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-save-bb-doc").addEventListener("click", async () => {
    const gid = $("select-bb-group").value;
    if (!gid || !state.selectedBbDoc) return;
    try {
      await apiRequest(
        `/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(state.selectedBbDoc)}`,
        {
          method: "PUT",
          body: { content: $("textarea-bb-content").value, actor: "user" },
        },
      );
      $("bb-save-status").textContent = "Saved";
      await selectBlackboardDoc(gid, state.selectedBbDoc);
      showToast("Blackboard document saved");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-toggle-bb-lock").addEventListener("click", async () => {
    const gid = $("select-bb-group").value;
    if (!gid || !state.selectedBbDoc || !state.bbCurrentDoc) return;
    try {
      await apiRequest(
        `/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(state.selectedBbDoc)}/lock`,
        {
          method: "POST",
          body: { locked: !state.bbCurrentDoc.locked, actor: "user" },
        },
      );
      await loadBlackboardDocs();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-save-user-md").addEventListener("click", async () => {
    try {
      const res = await apiRequest("/v1/memory/user", {
        method: "PUT",
        body: { content: $("textarea-user-md").value },
      });
      $("textarea-user-md").value = res.content || $("textarea-user-md").value;
      $("user-md-status").textContent = res.redacted ? "Saved (secrets redacted)" : "Saved";
      showToast(res.redacted ? "USER.md saved with secret redaction" : "USER.md saved");
    } catch (err) {
      $("user-md-status").textContent = err.message;
      showToast(err.message, "error");
    }
  });

  $("btn-save-bot-profile").addEventListener("click", async () => {
    const botId = $("select-profile-bot").value || state.selectedBotId;
    if (!botId) return;
    try {
      const res = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/profile`, {
        method: "PUT",
        body: {
          soul: $("textarea-bot-soul").value,
          memory: $("textarea-bot-memory").value,
        },
      });
      if (res.soul !== undefined) $("textarea-bot-soul").value = res.soul;
      if (res.memory !== undefined) $("textarea-bot-memory").value = res.memory;
      $("bot-profile-status").textContent = res.redacted ? "Saved (secrets redacted)" : "Saved";
      showToast("Bot profile saved");
    } catch (err) {
      $("bot-profile-status").textContent = err.message;
      showToast(err.message, "error");
    }
  });

  // Inbox Refresh
  $("btn-refresh-inbox").addEventListener("click", () => refreshInbox());

  // Modals
  $("btn-active-model").addEventListener("click", () => openModelSwitcher(state.selectionType === "room" ? "room" : "bot"));
  $("select-model-scope").addEventListener("change", () => syncModelScopeTargets());
  $("btn-open-spawn-modal").addEventListener("click", () => openModal("modal-spawn-blueprint"));
  $("btn-open-group-modal").addEventListener("click", () => openModal("modal-create-group"));
  $("btn-open-room-modal").addEventListener("click", () => openModal("modal-create-room"));
  $("btn-open-bot-modal").addEventListener("click", () => openModal("modal-create-bot"));
  $("btn-trigger-standup").addEventListener("click", () => openStandupModal());

  for (const closeBtn of document.querySelectorAll(".modal-close")) {
    closeBtn.addEventListener("click", closeModals);
  }
  $("modal-backdrop").addEventListener("click", (e) => {
    if (e.target === $("modal-backdrop")) closeModals();
  });

  $("form-model-switcher").addEventListener("submit", async (e) => {
    e.preventDefault();
    const scope = $("select-model-scope").value;
    const target = $("select-model-target").value;
    const model = $("input-model-value").value.trim();
    if (!model) return;

    try {
      if (scope === "bot") {
        await apiRequest(`/v1/bots/${encodeURIComponent(target)}`, {
          method: "PATCH",
          body: { model },
        });
      } else if (scope === "room") {
        await apiRequest("/v1/bots/bulk-model", {
          method: "POST",
          body: { room: target, model },
        });
      } else if (scope === "role") {
        await apiRequest("/v1/bots/bulk-model", {
          method: "POST",
          body: { role: target, model },
        });
      } else {
        await apiRequest("/v1/bots/bulk-model", {
          method: "POST",
          body: { all: true, model },
        });
      }
      closeModals();
      await refreshBots();
      showToast(`Updated model to ${model}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-spawn-blueprint").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("input-spawn-name").value.trim();
    const blueprint = $("select-spawn-blueprint").value;
    const repo_path = $("input-spawn-repo").value.trim();
    try {
      const res = await apiRequest("/v1/groups/spawn", {
        method: "POST",
        body: repo_path ? { name, blueprint, repo_path } : { name, blueprint },
      });
      closeModals();
      $("input-spawn-name").value = "";
      $("input-spawn-repo").value = "";
      if (res.group && res.group.id) state.selectedGroupId = res.group.id;
      await Promise.all([refreshBots(), refreshGroupsAndRooms()]);
      showToast(`Spawned ${blueprint} group '${name}'`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-create-group").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("input-group-name").value.trim();
    const description = $("input-group-desc").value.trim();
    const repo_path = $("input-group-repo").value.trim();
    try {
      const res = await apiRequest("/v1/groups", {
        method: "POST",
        body: { name, description, repo_path: repo_path || null },
      });
      closeModals();
      $("input-group-name").value = "";
      $("input-group-desc").value = "";
      $("input-group-repo").value = "";
      if (res.group && res.group.id) state.selectedGroupId = res.group.id;
      await refreshGroupsAndRooms();
      showToast(`Created group '${name}'`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-create-room").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("input-room-name").value.trim();
    const group_id = $("select-room-group").value || null;
    const purpose = $("input-room-purpose").value.trim();
    const lead_bot = $("select-room-lead").value || null;
    try {
      const res = await apiRequest("/v1/rooms", {
        method: "POST",
        body: { name, group_id, purpose, lead_bot },
      });
      closeModals();
      $("input-room-name").value = "";
      $("input-room-purpose").value = "";
      await refreshGroupsAndRooms();
      if (res.room && res.room.id) await selectRoom(res.room.id);
      showToast(`Created room #${name}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-create-bot").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("input-bot-name").value.trim();
    const role = $("select-bot-role").value;
    const model = $("input-bot-model").value.trim();
    try {
      const created = await apiRequest("/v1/bots", {
        method: "POST",
        body: model ? { name, role, model } : { name, role },
      });
      closeModals();
      $("input-bot-name").value = "";
      $("input-bot-model").value = "";
      await refreshBots();
      await selectBot(created.id);
      showToast(`Created bot @${created.name}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// Init
applyTheme(state.theme);
setupEventListeners();
connectAndHydrate();
