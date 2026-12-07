// Flora web UI. Vanilla ES module, no build step.
// Sections: constants/state, DOM helpers, markdown, API/SSE, theme/connection,
// data loaders, router, nav, transcript, composer, chief, room, views,
// modals, settings, bootstrap.

// ============================================================ constants/state
const STORAGE_KEYS = { baseUrl: "flora.baseUrl", token: "flora.token", theme: "flora.theme" };

const KANBAN_COLUMNS = [
  { key: "todo", apiStatus: "backlog", label: "To Do", next: "in_progress", nextLabel: "Start" },
  { key: "in_progress", apiStatus: "in_progress", label: "In Progress", next: "in_review", nextLabel: "Review" },
  { key: "in_review", apiStatus: "in_review", label: "In Review", next: "done", nextLabel: "Done" },
  { key: "blocked", apiStatus: "blocked", label: "Blocked", next: "in_progress", nextLabel: "Resume" },
  { key: "done", apiStatus: "done", label: "Done", next: null, nextLabel: null },
];
const BUILTIN_BLUEPRINTS = ["fullstack-squad", "research-desk", "security-audit"];
const BOT_ROLES = ["lead", "implementer", "reviewer", "tester", "researcher", "observer"];
const MODEL_SCOPE_ROLES = ["coordinator", "lead", "implementer", "reviewer", "tester", "researcher", "observer"];

let composerPopAbort = null;

const state = {
  baseUrl: (localStorage.getItem(STORAGE_KEYS.baseUrl) || window.location.origin).replace(/\/+$/, ""),
  token: localStorage.getItem(STORAGE_KEYS.token) || "",
  theme: localStorage.getItem(STORAGE_KEYS.theme) === "light" ? "light" : "dark",
  connection: "offline", // offline | auth | connected
  route: { name: "chief", arg: null },
  lastViewRoute: "#/chief",
  routeToken: 0,
  bots: [],
  groups: [],
  rooms: [],
  models: [],
  approvals: [],
  drafts: [],
  auditLog: [],
  tasks: [],
  stats: null,
  handoffCount: 0,
  recent: [],
  selectedGroupId: null,
  selectedBbDoc: null,
  selectedBotId: null,
  chat: null, // active chat controller state (chief thread or room)
  resolvedCards: [], // approvals resolved this session, kept inline with their result text
  turnModel: "",
  globalSseAbort: null,
  streamSseAbort: null,
};

// ============================================================ DOM helpers
const $ = (id) => document.getElementById(id);

function clearEl(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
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
      if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  if (opts.onClick) node.addEventListener("click", opts.onClick);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

// Static, trusted icon markup only (never user text).
const ICONS = {
  chevron: '<path d="M6 9l6 6 6-6"></path>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h8"></path>',
  check: '<path d="M5 12l5 5 9-10"></path>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"></path>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"></rect>',
  plus: '<path d="M12 5v14M5 12h14"></path>',
  close: '<path d="M6 6l12 12M18 6L6 18"></path>',
  pause: '<path d="M8 5v14M16 5v14"></path>',
  play: '<path d="M7 5l12 7-12 7Z"></path>',
  user: '<circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6"></path>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"></path>',
};

function icon(name, size = 16) {
  const holder = document.createElement("span");
  holder.innerHTML = `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return holder.firstChild;
}

function iconButton(name, label, onClick, cls = "") {
  const b = el("button", { type: "button", className: `sel icon-btn ${cls}`.trim(), attrs: { "aria-label": label }, title: label, onClick });
  b.appendChild(icon(name));
  return b;
}

function showToast(message, kind = "info") {
  const toast = el("div", { className: `toast ${kind === "error" ? "error" : kind === "warn" ? "warn" : ""}`, text: message });
  $("toast-container").appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

function copyText(text) {
  const done = () => showToast("Copied");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => legacyCopy(text, done));
  } else {
    legacyCopy(text, done);
  }
}
function legacyCopy(text, done) {
  const ta = el("textarea", { value: text });
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); done(); } catch { showToast("Copy failed", "error"); }
  ta.remove();
}

function shortModel(m) {
  return String(m || "").split("/").pop() || "model";
}
function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fmtUsd(n) {
  const v = Number(n || 0);
  return `$${v >= 0.01 || v === 0 ? v.toFixed(2) : v.toFixed(4)}`;
}
function fmtCount(n) {
  const v = Number(n || 0);
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(v);
}
function truncate(s, n) {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
function parseJsonSafe(s) {
  if (s && typeof s === "object") return s;
  try { return JSON.parse(s); } catch { return null; }
}

// ============================================================ markdown (safe: builds DOM nodes)
function renderInline(text, parent) {
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\))/;
  let rest = String(text);
  while (rest.length > 0) {
    const m = re.exec(rest);
    if (!m) { appendWithBreaks(rest, parent); break; }
    if (m.index > 0) appendWithBreaks(rest.slice(0, m.index), parent);
    if (m[1]) {
      parent.appendChild(el("code", { text: m[1].slice(1, -1) }));
    } else if (m[2]) {
      const b = el("strong");
      renderInline(m[2].slice(2, -2), b);
      parent.appendChild(b);
    } else {
      const label = m[3].slice(1, m[3].indexOf("]("));
      const a = el("a", { text: label, attrs: { href: m[4], target: "_blank", rel: "noopener noreferrer" } });
      parent.appendChild(a);
    }
    rest = rest.slice(m.index + m[0].length);
  }
}
function appendWithBreaks(text, parent) {
  const parts = text.split("\n");
  parts.forEach((p, i) => {
    if (i > 0) parent.appendChild(document.createElement("br"));
    if (p) parent.appendChild(document.createTextNode(p));
  });
}

function codeBlock(lang, code) {
  const head = el("div", { className: "codeblock-head" }, [el("span", { text: lang || "text" })]);
  head.appendChild(iconButton("copy", "Copy code", () => copyText(code)));
  return el("div", { className: "codeblock" }, [head, el("pre", {}, [el("code", { text: code })])]);
}

function renderMarkdown(src) {
  const root = el("div", { className: "md" });
  const lines = String(src || "").replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length === 0) return;
    const p = el("p");
    renderInline(para.join("\n"), p);
    root.appendChild(p);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flushPara();
      const buf = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i += 1; }
      i += 1; // closing fence (or EOF while streaming)
      root.appendChild(codeBlock(fence[1], buf.join("\n")));
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const list = el(ul ? "ul" : "ol");
      const re = ul ? /^\s*[-*]\s+(.*)$/ : /^\s*\d+[.)]\s+(.*)$/;
      while (i < lines.length) {
        const mm = re.exec(lines[i]);
        if (!mm) break;
        const li = el("li");
        renderInline(mm[1], li);
        list.appendChild(li);
        i += 1;
      }
      root.appendChild(list);
      continue;
    }
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      const p = el("p", { className: "h" });
      renderInline(h[1], p);
      root.appendChild(p);
      i += 1;
      continue;
    }
    if (line.trim() === "") { flushPara(); i += 1; continue; }
    para.push(line);
    i += 1;
  }
  flushPara();
  return root;
}

// ============================================================ API + SSE
function authFailed() {
  state.connection = "auth";
  paintConnection();
  $("auth-banner").classList.remove("hidden");
}

async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (options.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const resp = await fetch(`${state.baseUrl}${path}`, {
    ...options,
    headers,
    body: options.body !== undefined && typeof options.body !== "string" ? JSON.stringify(options.body) : options.body,
  });
  const text = await resp.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
  }
  if (resp.status === 401) {
    authFailed();
    throw new Error((data && data.error) || "Unauthorized: valid bearer token required");
  }
  if (!resp.ok) throw new Error((data && data.error) || `HTTP ${resp.status}`);
  return data;
}

async function connectSSE(path, onEvent, signal) {
  const headers = new Headers({ Accept: "text/event-stream" });
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  const resp = await fetch(`${state.baseUrl}${path}`, { method: "GET", headers, signal });
  if (resp.status === 401) { authFailed(); return; }
  if (!resp.ok || !resp.body) throw new Error(`SSE HTTP ${resp.status}`);

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let currentId = "";
  let dataLines = [];
  const dispatchFrame = () => {
    if (dataLines.length === 0) { currentEvent = "message"; currentId = ""; return; }
    const rawData = dataLines.join("\n");
    let parsed = rawData;
    try { parsed = JSON.parse(rawData); } catch { /* keep raw string */ }
    onEvent({ event: currentEvent, id: currentId, data: parsed });
    currentEvent = "message";
    currentId = "";
    dataLines = [];
  };
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      let line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line === "") { dispatchFrame(); continue; }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) currentEvent = line.slice(6).trim();
      else if (line.startsWith("id:")) currentId = line.slice(3).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
  }
}

function startGlobalSSE() {
  if (state.globalSseAbort) state.globalSseAbort.abort();
  if (!state.token) return;
  const ac = new AbortController();
  state.globalSseAbort = ac;
  (async () => {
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
  })();
}

function swallow(p) {
  return Promise.resolve(p).catch((e) => console.warn(e));
}

function pushRecent(label, text) {
  state.recent.unshift({ label, text });
  state.recent = state.recent.slice(0, 5);
  if (state.route.name === "chief") renderAside();
}

function handleGlobalEvent({ event, data }) {
  if (event === "ready") {
    state.connection = "connected";
    paintConnection();
    $("auth-banner").classList.add("hidden");
    return;
  }
  const t = (data && data.event_type) || event;
  const p = (data && data.payload) || {};
  const route = state.route.name;
  if (t === "bot_created" || t === "bot_updated" || t === "bot_deleted" || t === "models_updated") {
    swallow(refreshBots().then(() => { if (route === "bots") renderRoute(true); if (route === "chief") renderAside(); }));
    if (t === "models_updated") swallow(refreshModels());
  } else if (["group_created", "group_deleted", "group_spawned", "room_created", "room_paused", "room_resumed", "room_member_added", "room_member_removed"].includes(t)) {
    swallow(refreshGroupsAndRooms().then(() => {
      if (route === "rooms") renderRoute(true);
      if (route === "room") renderRoomHeader();
    }));
    if (t === "group_spawned") pushRecent(p.group_name || "group", `spawned from ${p.blueprint || "blueprint"}`);
  } else if (t === "task_created" || t === "task_updated" || t === "task_unlocked") {
    if (route === "tasks") swallow(refreshTasks());
    if (t === "task_created") pushRecent("Task", `created: ${p.title || p.task_id || ""}`);
    if (t === "task_updated") {
      const known = state.tasks.find((x) => x.id === p.task_id);
      pushRecent(known ? known.title : "Task", `now ${String(p.status || "").replace(/_/g, " ")}`);
    }
  } else if (t === "approval_required" || t === "approval_resolved") {
    swallow(refreshInbox());
  } else if (["draft_created", "draft_updated", "draft_executed", "draft_discarded"].includes(t)) {
    swallow(refreshInbox());
  } else if (t === "blackboard_updated") {
    if (route === "blackboard") swallow(loadBlackboardDocs());
    pushRecent(p.name || "Blackboard", `updated, v${p.version || "?"}${p.locked ? ", locked" : ""}`);
  } else if (t === "skill_learned" || t === "skill_archived") {
    if (route === "bots") swallow(loadBotSkills());
  } else if (t === "routine_completed") {
    swallow(refreshStats());
    pushRecent(p.name || "Routine", "completed");
  } else if (t === "done") {
    swallow(refreshStats());
    swallow(refreshHandoffs());
  } else if (t === "handoff_required") {
    swallow(refreshHandoffs());
  } else if (t === "bot_role_updated") {
    pushRecent(`@${p.name || "bot"}`, `now ${p.role || "updated"}`);
  }
}

// ============================================================ theme + connection
function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
}

function connectionHost() {
  try {
    const u = new URL(state.baseUrl);
    const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
    return `${local ? "local" : "remote"} · ${u.host}`;
  } catch {
    return state.baseUrl || "unknown";
  }
}

function paintConnection() {
  const dot = $("conn-dot");
  dot.className = `dot ${state.connection === "connected" ? "ok" : state.connection === "auth" ? "warn" : "err"}`;
  $("conn-label").textContent = connectionHost();
  $("conn").title = state.connection === "connected" ? "Connected" : state.connection === "auth" ? "Token required" : "Daemon unreachable";
  const mobileDot = document.querySelector("#nav-settings");
  if (mobileDot) mobileDot.title = $("conn").title;
}

// ============================================================ lookups + data loaders
const getBotById = (id) => state.bots.find((b) => b.id === id) || null;
const getBotByName = (n) => state.bots.find((b) => b.name === n) || null;
const getGroupById = (id) => state.groups.find((g) => g.id === id) || null;
const getRoomById = (id) => state.rooms.find((r) => r.id === id) || null;
const getCoordinatorBot = () => state.bots.find((b) => b.is_coordinator) || state.bots.find((b) => b.name === "chief") || state.bots[0] || null;
const botLabel = (id) => { const b = getBotById(id); return b ? `@${b.name}` : "@bot"; };

function skillSlugFromSummary(skill) {
  if (skill && skill.path) {
    const parts = skill.path.split(/[/\\]+/).filter(Boolean);
    if (parts.length >= 2 && parts[parts.length - 1].toUpperCase() === "SKILL.MD") return parts[parts.length - 2];
  }
  return String((skill && skill.name) || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function normalizeTaskColumnKey(status) {
  const s = String(status || "backlog").toLowerCase();
  if (s === "backlog" || s === "todo") return "todo";
  if (["in_progress", "in_review", "blocked", "done"].includes(s)) return s;
  return "todo";
}

async function refreshStats() {
  try {
    state.stats = await apiRequest("/v1/stats");
    if (state.route.name === "chief") renderAside();
    if (state.route.name === "telemetry") renderRoute(true);
  } catch { /* transient */ }
}

async function refreshModels() {
  try {
    const res = await apiRequest("/v1/models");
    state.models = res.models || [];
  } catch { /* cache may be empty */ }
}

function modelChoices() {
  const seen = new Set();
  const out = [];
  for (const m of state.models) {
    const full = String(m.model_id).includes("/") ? m.model_id : `${m.provider_id}/${m.model_id}`;
    if (!seen.has(full)) { seen.add(full); out.push(full); }
  }
  return out;
}

async function refreshBots() {
  const res = await apiRequest("/v1/bots");
  state.bots = res.bots || [];
  if (!state.selectedBotId || !getBotById(state.selectedBotId)) {
    const c = getCoordinatorBot();
    state.selectedBotId = c ? c.id : null;
  }
}

async function refreshGroupsAndRooms() {
  const [g, r] = await Promise.all([apiRequest("/v1/groups"), apiRequest("/v1/rooms")]);
  state.groups = g.groups || [];
  state.rooms = r.rooms || [];
  if ((!state.selectedGroupId || !getGroupById(state.selectedGroupId)) && state.groups.length) {
    state.selectedGroupId = state.groups[0].id;
  }
  renderNavRooms();
}

async function refreshInbox() {
  const [a, d, au] = await Promise.all([
    apiRequest("/v1/approvals?status=pending"),
    apiRequest("/v1/drafts?status=pending"),
    apiRequest("/v1/audit?limit=40"),
  ]);
  state.approvals = a.approvals || [];
  state.drafts = d.drafts || [];
  state.auditLog = au.entries || [];
  const total = state.approvals.length + state.drafts.length;
  const badge = $("inbox-badge");
  badge.textContent = String(total);
  badge.classList.toggle("hidden", total === 0);
  if (state.route.name === "inbox") renderInboxBody();
  if (state.route.name === "chief" || state.route.name === "room") { renderTranscript(); }
  if (state.route.name === "chief") renderAside();
}

async function refreshHandoffs() {
  try {
    const lists = await Promise.all(state.bots.map((b) => apiRequest(`/v1/bots/${encodeURIComponent(b.id)}/threads`).catch(() => ({ threads: [] }))));
    state.handoffCount = lists.reduce((n, r) => n + (r.threads || []).filter((t) => t.status === "handoff_required").length, 0);
    if (state.route.name === "chief") renderAside();
  } catch { /* ignore */ }
}

async function refreshTasks() {
  const gid = state.selectedGroupId || "";
  const res = await apiRequest(`/v1/tasks${gid ? `?group=${encodeURIComponent(gid)}` : ""}`);
  state.tasks = res.tasks || [];
  if (state.route.name === "tasks") renderKanban();
}

// ============================================================ router
const ROUTES = ["chief", "room", "inbox", "tasks", "rooms", "bots", "blackboard", "standup", "telemetry", "settings"];

function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [name, ...rest] = raw.split("/");
  const arg = rest.length ? decodeURIComponent(rest.join("/")) : null;
  if (!name) return { name: "chief", arg: null };
  if (!ROUTES.includes(name)) return { name: "chief", arg: null };
  return { name, arg };
}

function stopStream() {
  if (state.streamSseAbort) state.streamSseAbort.abort();
  state.streamSseAbort = null;
}

async function onRouteChange() {
  const next = parseHash();
  if (next.name === "settings") {
    openSettings();
    updateNavCurrent();
    // Keep the underlying view; if nothing rendered yet show chief.
    if (!state.rendered) { state.route = { name: "chief", arg: null }; await renderRoute(); }
    return;
  }
  closeModalsSilently();
  state.lastViewRoute = window.location.hash || "#/chief";
  state.route = next;
  await renderRoute();
}

async function renderRoute(soft = false) {
  const token = ++state.routeToken;
  const r = state.route;
  if (!soft) {
    const pn = document.getElementById("room-paused-note");
    if (pn) pn.remove();
    stopStream();
    state.chat = null;
    $("composer-slot").replaceChildren();
  }
  state.rendered = true;
  updateNavCurrent();
  const head = $("main-head");
  const scroll = $("main-scroll");
  const prevScroll = scroll.scrollTop;
  const isChat = r.name === "chief" || r.name === "room";
  $("aside").classList.toggle("hidden", !isChat);
  scroll.className = "pane main-scroll";

  if (!state.token) {
    head.className = "main-head";
    head.replaceChildren(el("h1", { text: "Flora" }));
    scroll.replaceChildren(el("div", { className: "view narrow" }, [el("p", { className: "muted", text: "Connect to a daemon with a bearer token to get started. Open Settings or use the token field above." })]));
    $("aside").classList.add("hidden");
    return;
  }
  try {
    if (r.name === "chief") await viewChief(token, soft);
    else if (r.name === "room") await viewRoom(token, r.arg, soft);
    else if (r.name === "inbox") await viewInbox();
    else if (r.name === "tasks") await viewTasks();
    else if (r.name === "rooms") await viewRooms();
    else if (r.name === "bots") await viewBots();
    else if (r.name === "blackboard") await viewBlackboard();
    else if (r.name === "standup") await viewStandup();
    else if (r.name === "telemetry") await viewTelemetry();
  } catch (err) {
    if (token === state.routeToken) showToast(err.message, "error");
  }
  if (soft && !isChat) scroll.scrollTop = prevScroll;
}

// ============================================================ nav
function updateNavCurrent() {
  const r = state.route.name;
  const settingsOpen = parseHash().name === "settings";
  for (const a of document.querySelectorAll("[data-route]")) {
    const key = a.dataset.route;
    const current = settingsOpen ? key === "settings" : key === r;
    if (current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  for (const a of document.querySelectorAll(".nav-room")) {
    const cur = !settingsOpen && r === "room" && a.dataset.roomId === state.route.arg;
    if (cur) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

function renderNavRooms() {
  const tree = $("nav-room-tree");
  const openState = new Map();
  for (const d of tree.querySelectorAll("details[data-group]")) openState.set(d.dataset.group, d.open);
  clearEl(tree);

  const byGroup = new Map();
  const ungrouped = [];
  for (const r of state.rooms) {
    if (r.group_id) {
      if (!byGroup.has(r.group_id)) byGroup.set(r.group_id, []);
      byGroup.get(r.group_id).push(r);
    } else ungrouped.push(r);
  }
  const roomLink = (r) => el("a", { className: "sel nav-room", attrs: { href: `#/room/${encodeURIComponent(r.id)}`, "data-room-id": r.id } }, [
    el("span", { className: "hash", text: "#" }),
    el("span", { text: r.name }),
    r.paused ? el("span", { className: "meta", text: "paused" }) : null,
  ]);
  const chev = () => icon("chevron", 12).cloneNode(true);
  const mkGroup = (key, label, rooms) => {
    const det = el("details", { attrs: { "data-group": key, open: openState.has(key) ? (openState.get(key) ? true : null) : true }, className: "nav-group" });
    const sum = el("summary", {}, [chev(), el("span", { text: label }), el("span", { className: "count", text: String(rooms.length) })]);
    sum.querySelector("svg").classList.add("chev");
    det.appendChild(sum);
    det.appendChild(el("div", { className: "nav-group-body" }, rooms.map(roomLink)));
    return det;
  };
  if (state.groups.length === 0 && ungrouped.length === 0) {
    tree.appendChild(el("div", { className: "nav-empty", text: "No rooms yet" }));
  } else {
    for (const g of state.groups) tree.appendChild(mkGroup(g.id, g.name, byGroup.get(g.id) || []));
    if (ungrouped.length) tree.appendChild(mkGroup("_ungrouped", "Ungrouped", ungrouped));
  }
  updateNavCurrent();
}

// ============================================================ transcript (shared by Chief + rooms)
function toolEntryFromCall(tc, resultMsg) {
  const name = tc.name || (tc.function && tc.function.name) || "tool";
  const rawArgs = tc.arguments_json || (tc.function && tc.function.arguments) || tc.arguments || (tc.args ? JSON.stringify(tc.args) : "");
  return { name, args: rawArgs, result: resultMsg ? resultMsg.content || "" : null, isError: false };
}

function summarizeArgs(raw) {
  const obj = parseJsonSafe(raw);
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    const parts = Object.entries(obj).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
    return truncate(parts.join(", "), 140);
  }
  return truncate(raw, 140);
}

function toolsDisclosure(entries, key, opts = {}) {
  const c = state.chat;
  const open = c && c.openKeys.has(key);
  const n = entries.length;
  const label = opts.running ? `Using ${n} tool${n === 1 ? "" : "s"}` : `Used ${n} tool${n === 1 ? "" : "s"}`;
  const sum = el("summary", {}, [el("span", { text: label }), icon("chevron", 14)]);
  sum.lastChild.classList.add("chev");
  const body = el("div", { className: "tools-body" }, entries.map((t) => {
    const second = t.result != null && t.result !== ""
      ? `${summarizeArgs(t.args)}${t.args ? " → " : ""}${truncate(t.result, 100)}`
      : summarizeArgs(t.args);
    return el("div", { className: "tool-row" }, [
      el("span", { className: "tname", text: t.name }),
      second ? el("span", { className: `tsum${t.isError ? " err" : ""}`, text: second }) : null,
    ]);
  }));
  const det = el("details", { className: "tools", attrs: { open: open ? true : null } }, [sum, body]);
  det.addEventListener("toggle", () => {
    if (!c) return;
    if (det.open) c.openKeys.add(key); else c.openKeys.delete(key);
  });
  return el("div", { className: "msg-assistant" }, [det]);
}

function reasoningNode(text, open) {
  const sum = el("summary", {}, [el("span", { text: "Reasoning" }), icon("chevron", 14)]);
  sum.lastChild.classList.add("chev");
  return el("details", { className: "reasoning", attrs: { open: open ? true : null } }, [sum, el("div", { className: "body", text })]);
}

function assistantNode(m, opts) {
  const kids = [];
  if (opts.showSender) {
    const bot = m.sender_bot_id ? getBotById(m.sender_bot_id) : null;
    const name = bot ? bot.name : "bot";
    kids.push(el("div", { className: "sender" }, [
      el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: name.charAt(0).toUpperCase() }),
      el("span", { className: "name", text: `@${name}` }),
      el("span", { className: "meta", text: [bot ? bot.role : "", m.model_used || ""].filter(Boolean).join(" · ") }),
      el("span", { className: "time", text: fmtTime(m.created_at) }),
    ]));
  }
  if (m.reasoning_content) kids.push(reasoningNode(m.reasoning_content, false));
  if (m.content) {
    kids.push(renderMarkdown(m.content));
    kids.push(el("div", { className: "msg-tools" }, [iconButton("copy", "Copy", () => copyText(m.content))]));
  }
  return el("div", { className: "msg-assistant" }, kids);
}

function handoffFromNode(m) {
  const from = getRoomById(m.from_room_id);
  const bot = m.sender_bot_id ? getBotById(m.sender_bot_id) : null;
  return el("div", { className: "handoff-from" }, [
    el("div", { className: "top" }, [
      icon("arrow", 14),
      el("span", {}, ["Handoff from ", el("b", { text: from ? `#${from.name}` : "another room" })]),
      el("span", { className: "time", text: fmtTime(m.created_at) }),
    ]),
    bot ? el("div", { className: "line" }, [el("b", { text: `@${bot.name}` })]) : null,
    el("div", { className: "muted" }, [renderMarkdown(m.content || "")]),
  ]);
}

function eventLine(name, text) {
  return el("div", { className: "event-line", attrs: { role: "status" } }, [
    el("span", { className: "rule", attrs: { "aria-hidden": "true" } }),
    icon("user", 12),
    el("span", {}, [el("span", { className: "ev", text: name }), text ? ` · ${text}` : ""]),
    el("span", { className: "rule", attrs: { "aria-hidden": "true" } }),
  ]);
}

function buildMessageNodes(messages, opts) {
  const results = new Map();
  for (const m of messages) if (m.role === "tool" && m.tool_call_id) results.set(m.tool_call_id, m);
  const nodes = [];
  let batch = [];
  let g = 0;
  const flush = () => {
    if (batch.length) { nodes.push(toolsDisclosure(batch, `h${g}`)); g += 1; batch = []; }
  };
  for (const m of messages) {
    if (m.role === "tool") continue;
    if (m.role === "user" || m.sender_type === "user") {
      flush();
      nodes.push(el("div", { className: "msg-user", text: m.content || "" }));
      continue;
    }
    if (m.role === "system" || m.sender_type === "system") {
      flush();
      if (m.content) nodes.push(eventLine("system", truncate(m.content, 160)));
      continue;
    }
    if (m.from_room_id) { flush(); nodes.push(handoffFromNode(m)); continue; }
    if ((m.content && m.content.trim()) || m.reasoning_content) {
      flush();
      nodes.push(assistantNode(m, opts));
    }
    for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) batch.push(toolEntryFromCall(tc, results.get(tc.id)));
  }
  flush();
  return nodes;
}

function approvalContext(a) {
  const room = a.room_id ? getRoomById(a.room_id) : null;
  if (room) {
    const grp = room.group_id ? getGroupById(room.group_id) : null;
    return grp ? `${grp.name}/#${room.name}` : `#${room.name}`;
  }
  return a.bot_id ? botLabel(a.bot_id) : "workspace";
}

function approvalCommand(a) {
  const args = parseJsonSafe(a.args || a.args_json);
  if (args && typeof args === "object") {
    if (typeof args.command === "string") return args.command;
    const s = summarizeArgs(args);
    return s ? `${a.tool_name} ${s}` : a.tool_name;
  }
  return a.tool_name;
}

function approvalCardNode(a) {
  const botName = botLabel(a.bot_id);
  const actions = el("div", { className: "actions" });
  const mk = (label, cls, approved, scope) => {
    const b = el("button", { type: "button", className: cls, text: label });
    b.addEventListener("click", () => {
      for (const x of actions.querySelectorAll("button")) x.disabled = true;
      resolveApproval(a, approved, scope);
    });
    return b;
  };
  actions.append(
    mk("Approve once", "btn btn-primary", true, "once"),
    mk("Allow for this thread", "btn", true, "thread"),
    mk(`Allow for ${botName}`, "btn", true, "bot"),
    mk("Deny", "btn btn-quiet", false, "once"),
  );
  return el("div", { className: "decision", attrs: { "data-approval-id": a.id } }, [
    el("div", { className: "kicker" }, [el("span", { className: "dot", attrs: { "aria-hidden": "true" } }), `Approval needed · ${approvalContext(a)}`]),
    el("div", { className: "line" }, [el("b", { text: botName }), ` ${a.action_summary ? `wants to: ${a.action_summary}` : `wants to use ${a.tool_name}`}`]),
    el("code", { className: "cmd", text: approvalCommand(a) }),
    actions,
  ]);
}

function resolvedCardNode(rc) {
  return el("div", { className: "decision" }, [
    el("div", { className: "kicker" }, [el("span", { className: "dot", attrs: { "aria-hidden": "true" } }), `Approval · ${rc.ctx}`]),
    el("div", { className: "line", text: rc.summary }),
    el("code", { className: "cmd", text: rc.cmd }),
    el("div", { className: "result", text: rc.text }),
  ]);
}

function handoffCardNode(c) {
  const note = el("input", { type: "text", attrs: { placeholder: "Optional guidance to resume with", "aria-label": "Resume note" } });
  const resume = el("button", { type: "button", className: "btn btn-primary", text: "Resume" });
  resume.addEventListener("click", () => resumeHandoff(c, note.value.trim(), resume));
  return el("div", { className: "decision" }, [
    el("div", { className: "kicker" }, [el("span", { className: "dot", attrs: { "aria-hidden": "true" } }), "Handoff required"]),
    el("div", { className: "line", text: (c.thread && c.thread.handoff_note) || "The bot paused and asked for a human to take over." }),
    el("div", { className: "actions" }, [note, resume]),
  ]);
}

function renderTranscript() {
  const host = document.getElementById("transcript");
  const c = state.chat;
  if (!host || !c) return;
  const scroll = $("main-scroll");
  const stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
  const opts = { showSender: c.kind === "room" };
  const nodes = buildMessageNodes(c.messages, opts);

  for (const text of c.pending) nodes.push(el("div", { className: "msg-user", text }));

  if (c.streamItems.length) {
    const entries = [];
    for (const it of c.streamItems) {
      if (it.kind === "tool_call") entries.push({ name: it.name, args: it.detail, result: null, isError: false });
      else {
        const last = [...entries].reverse().find((e) => e.name === it.name && e.result == null);
        if (last) { last.result = it.detail; last.isError = it.isError; }
        else entries.push({ name: it.name, args: "", result: it.detail, isError: it.isError });
      }
    }
    nodes.push(toolsDisclosure(entries, "live", { running: c.running }));
  }
  if (c.draft) {
    const kids = [];
    if (c.draft.reasoning) kids.push(reasoningNode(c.draft.reasoning, c.openKeys.has("live-reasoning")));
    if (c.draft.text) kids.push(renderMarkdown(c.draft.text));
    nodes.push(el("div", { className: "msg-assistant" }, kids));
  } else if (c.running && !c.streamItems.length) {
    nodes.push(el("div", { className: "msg-assistant" }, [el("div", { className: "typing", attrs: { "aria-label": "Working" } }, [el("span"), el("span"), el("span")])]));
  }

  for (const ev of c.events) nodes.push(eventLine(ev.name, ev.text));

  const pendingHere = state.approvals.filter((a) => a.status === "pending" && (c.kind === "thread" ? a.thread_id === c.threadId : a.room_id === c.roomId));
  for (const rc of state.resolvedCards) {
    if (c.kind === "thread" ? rc.thread_id === c.threadId : rc.room_id === c.roomId) nodes.push(resolvedCardNode(rc));
  }
  for (const a of pendingHere) nodes.push(approvalCardNode(a));
  if (c.kind === "thread" && c.thread && c.thread.status === "handoff_required") nodes.push(handoffCardNode(c));
  for (const e of c.errors) {
    nodes.push(el("div", { className: "tr-error", attrs: { role: "alert" } }, [
      el("span", { className: "dot", attrs: { "aria-hidden": "true" } }),
      el("div", {}, [el("div", { className: "t", text: e.title }), el("div", { className: "d", text: e.detail })]),
    ]));
  }
  if (nodes.length === 0) {
    nodes.push(el("div", { className: "tr-empty", text: c.kind === "room" ? `No messages in #${c.roomName} yet. @mention a bot to start work.` : "Start a conversation with Chief." }));
  }
  host.replaceChildren(...nodes);
  if (stick) scroll.scrollTop = scroll.scrollHeight;
}

async function resolveApproval(a, approved, scope) {
  try {
    await apiRequest(`/v1/approvals/${encodeURIComponent(a.id)}/resolve`, { method: "POST", body: { approved, scope } });
    const who = botLabel(a.bot_id);
    const text = !approved ? `Denied. ${who} was told to stop.`
      : scope === "thread" ? `Approved for this thread. ${who} is continuing.`
      : scope === "bot" ? `Approved for ${who} from now on.`
      : `Approved once. ${who} is continuing.`;
    state.resolvedCards.push({ id: a.id, thread_id: a.thread_id, room_id: a.room_id, ctx: approvalContext(a), summary: `${who} ${a.action_summary || a.tool_name}`, cmd: approvalCommand(a), text });
    showToast(approved ? `Approved (${scope})` : "Denied");
    await refreshInbox();
  } catch (err) {
    showToast(err.message, "error");
    renderTranscript();
  }
}

async function resumeHandoff(c, note, btn) {
  btn.disabled = true;
  try {
    await apiRequest(`/v1/threads/${encodeURIComponent(c.threadId)}/resume`, { method: "POST", body: note ? { note } : {} });
    c.thread = { ...(c.thread || {}), status: "running" };
    c.running = true;
    if (state.composer) state.composer.setRunning(true);
    renderTranscript();
    refreshHandoffs();
  } catch (err) {
    btn.disabled = false;
    showToast(err.message, "error");
  }
}

// ============================================================ composer
function buildComposer(cfg) {
  // cfg: { placeholder, label, hint, models: bool, mentions: bool, onSend(text), onCancel() }
  const ta = el("textarea", { id: "composer-input", attrs: { rows: 2, placeholder: cfg.placeholder, "aria-label": cfg.label } });
  const sendBtn = el("button", { type: "submit", className: "send-btn", attrs: { "aria-label": "Send" } }, [icon("send", 18)]);
  const status = el("span", { className: "composer-status" });
  const row = el("div", { className: "composer-row" });
  let running = false;
  let pillLabel = null;

  const box = el("div", { className: "composer-box" }, [ta, row]);

  if (cfg.models) {
    const bot = getCoordinatorBot();
    pillLabel = el("span");
    const pill = el("button", { type: "button", className: "sel model-pill", attrs: { "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": "Model for this turn" } }, [pillLabel, icon("chevron", 14)]);
    const paint = () => {
      const eff = state.turnModel || (bot && bot.model) || "default";
      pillLabel.textContent = shortModel(eff);
      pill.title = state.turnModel ? `This turn: ${eff}` : `Bot model: ${eff}`;
    };
    paint();
    let pop = null;
    const closePop = () => { if (pop) { pop.remove(); pop = null; pill.setAttribute("aria-expanded", "false"); } };
    const choose = (v) => { state.turnModel = v; paint(); closePop(); };
    pill.addEventListener("click", (e) => {
      e.stopPropagation();
      if (pop) { closePop(); return; }
      pill.setAttribute("aria-expanded", "true");
      const custom = el("input", { type: "text", attrs: { placeholder: "Other model or alias, Enter to use", "aria-label": "Custom model" } });
      custom.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); choose(custom.value.trim()); } });
      const opt = (label, v, cur) => {
        const b = el("button", { type: "button", className: "sel opt", text: label, attrs: { role: "option", "aria-current": cur ? "true" : null } });
        b.addEventListener("click", () => choose(v));
        return b;
      };
      const kids = [opt(`Default · ${shortModel(bot && bot.model)}`, "", !state.turnModel)];
      const choices = modelChoices();
      for (const m of choices) kids.push(opt(m, m, state.turnModel === m));
      if (choices.length === 0) kids.push(el("div", { className: "note", text: "No cached model list. Type a model or alias below." }));
      kids.push(custom);
      pop = el("div", { className: "popover", attrs: { role: "listbox" } }, kids);
      box.appendChild(pop);
      custom.focus();
    });
    // One set of document listeners per composer build; the previous build's are released.
    if (composerPopAbort) composerPopAbort.abort();
    composerPopAbort = new AbortController();
    const sig = { signal: composerPopAbort.signal };
    document.addEventListener("click", (e) => { if (pop && !pop.contains(e.target)) closePop(); }, sig);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); }, sig);
    row.appendChild(pill);
  }
  row.appendChild(status);
  row.appendChild(sendBtn);

  if (cfg.mentions) {
    const box2 = el("div", { className: "popover hidden", id: "mention-suggestions" });
    box.appendChild(box2);
    ta.addEventListener("input", () => {
      const pos = ta.selectionStart ?? ta.value.length;
      const prefix = ta.value.slice(0, pos);
      const m = prefix.match(/(?:^|\s)@([A-Za-z0-9_-]*)$/);
      if (!m || !state.chat || !state.chat.detail) { box2.classList.add("hidden"); return; }
      const needle = m[1].toLowerCase();
      const matches = (state.chat.detail.members || []).map((x) => getBotById(x.bot_id)).filter((b) => b && b.name.toLowerCase().startsWith(needle));
      clearEl(box2);
      if (!matches.length) { box2.classList.add("hidden"); return; }
      box2.classList.remove("hidden");
      for (const b of matches) {
        const o = el("button", { type: "button", className: "sel opt", text: `@${b.name}` });
        o.addEventListener("click", () => {
          const before = prefix.slice(0, prefix.length - needle.length - 1);
          ta.value = `${before}@${b.name} ${ta.value.slice(pos)}`;
          box2.classList.add("hidden");
          ta.focus();
        });
        box2.appendChild(o);
      }
    });
  }

  const form = el("form", { className: "composer", attrs: { autocomplete: "off" } }, [box, el("div", { className: "composer-hint", text: cfg.hint })]);
  const autoGrow = () => { ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`; };
  ta.addEventListener("input", autoGrow);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!running) form.requestSubmit();
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (running) { cfg.onCancel(); return; }
    const text = ta.value.trim();
    if (!text) return;
    ta.value = "";
    autoGrow();
    cfg.onSend(text);
  });

  return {
    node: form,
    textarea: ta,
    setRunning(r) {
      running = r;
      sendBtn.replaceChildren(icon(r ? "stop" : "send", 18));
      sendBtn.setAttribute("aria-label", r ? "Stop" : "Send");
      sendBtn.title = r ? "Stop this turn" : "Send";
      status.textContent = r ? "Turn running" : "";
    },
  };
}

function mountChat(headEls, composerCfg) {
  $("main-scroll").replaceChildren(el("div", { className: "transcript", id: "transcript" }));
  state.composer = buildComposer(composerCfg);
  $("composer-slot").replaceChildren(state.composer.node);
  return state.composer;
}

function newChat(kind, extra) {
  return { kind, messages: [], pending: [], streamItems: [], draft: null, events: [], errors: [], running: false, openKeys: new Set(), detail: null, thread: null, ...extra };
}

// ============================================================ Chief view
function setHead(title, opts = {}) {
  const head = $("main-head");
  head.className = `main-head${opts.ruled ? " ruled" : ""}`;
  const kids = [];
  if (opts.sub || opts.prefix) {
    kids.push(el("div", { className: "head-title" }, [
      el("h1", {}, [opts.prefix ? el("span", { className: "dim", text: opts.prefix }) : null, title]),
      opts.sub ? el("div", { className: "sub", text: opts.sub }) : null,
    ]));
  } else {
    kids.push(el("h1", { text: title }));
  }
  if (opts.actions && opts.actions.length) kids.push(el("div", { className: "head-actions" }, opts.actions));
  head.replaceChildren(...kids);
}

async function loadThreadMessages(c) {
  const [msgRes, threadsRes] = await Promise.all([
    apiRequest(`/v1/threads/${encodeURIComponent(c.threadId)}/messages?limit=200`),
    apiRequest(`/v1/bots/${encodeURIComponent(c.botId)}/threads`),
  ]);
  if (state.chat !== c) return;
  c.messages = msgRes.messages || [];
  c.thread = (threadsRes.threads || []).find((t) => t.id === c.threadId) || c.thread;
  c.pending = [];
  c.streamItems = [];
  c.draft = null;
  c.running = c.thread ? c.thread.status === "running" : false;
  if (state.composer) state.composer.setRunning(c.running);
  renderTranscript();
}

async function viewChief(token, soft) {
  if (soft && state.chat && state.chat.kind === "thread") return;
  setHead("Chief");
  const bot = getCoordinatorBot();
  const composer = mountChat(null, {
    placeholder: "Ask Chief anything",
    label: "Message Chief",
    hint: "Chief can make mistakes. Check approvals before you confirm.",
    models: true,
    onSend: (text) => sendThreadMessage(text),
    onCancel: () => cancelTurn(),
  });
  renderAside();
  if (!bot) {
    $("transcript").appendChild(el("div", { className: "tr-empty", text: "No coordinator bot found." }));
    return;
  }
  const res = await apiRequest(`/v1/bots/${encodeURIComponent(bot.id)}/threads`);
  if (token !== state.routeToken) return;
  let threads = (res.threads || []).filter((t) => !t.room_id);
  threads.sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)));
  let thread = threads[0];
  if (!thread) thread = await apiRequest(`/v1/bots/${encodeURIComponent(bot.id)}/threads`, { method: "POST", body: { title: "Chief" } });
  if (token !== state.routeToken) return;
  const c = newChat("thread", { botId: bot.id, threadId: thread.id, thread });
  state.chat = c;
  composer.setRunning(thread.status === "running");
  await loadThreadMessages(c);
  if (token !== state.routeToken) return;
  connectThreadStream(c);
  composer.textarea.focus();
}

async function sendThreadMessage(text) {
  const c = state.chat;
  if (!c || c.kind !== "thread") return;
  c.errors = [];
  c.pending.push(text);
  c.streamItems = [];
  c.draft = null;
  c.running = true;
  state.composer.setRunning(true);
  renderTranscript();
  const body = state.turnModel ? { content: text, model: state.turnModel } : { content: text };
  try {
    await apiRequest(`/v1/threads/${encodeURIComponent(c.threadId)}/messages`, { method: "POST", body });
  } catch (err) {
    c.running = false;
    c.errors.push({ title: "Could not send", detail: err.message });
    showToast(err.message, "error");
  }
  await swallow(loadThreadMessages(c));
  if (state.chat === c) {
    if (c.errors.length) c.running = false;
    state.composer.setRunning(c.running);
    renderTranscript();
  }
}

async function cancelTurn() {
  const c = state.chat;
  if (!c || !c.threadId) return;
  try {
    await apiRequest(`/v1/threads/${encodeURIComponent(c.threadId)}/cancel`, { method: "POST" });
    showToast("Cancellation requested", "warn");
  } catch (err) {
    showToast(err.message, "error");
  }
}

function connectThreadStream(c) {
  stopStream();
  const ac = new AbortController();
  state.streamSseAbort = ac;
  (async () => {
    try {
      await connectSSE(`/v1/threads/${encodeURIComponent(c.threadId)}/stream`, ({ event, data }) => handleThreadEvent(c, event, data || {}), ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) console.warn("Thread SSE ended:", err);
    }
  })();
}

function handleThreadEvent(c, event, data) {
  if (state.chat !== c || event === "ready") return;
  if (event === "text_delta" || event === "reasoning_delta") {
    c.running = true;
    if (!c.draft) c.draft = { text: "", reasoning: "" };
    if (event === "text_delta") c.draft.text += data.text || ""; else c.draft.reasoning += data.text || "";
    state.composer.setRunning(true);
    renderTranscript();
  } else if (event === "tool_call") {
    c.running = true;
    c.streamItems.push({ kind: "tool_call", name: data.name || "tool", detail: data.arguments_json || "" });
    state.composer.setRunning(true);
    renderTranscript();
  } else if (event === "tool_result") {
    c.streamItems.push({ kind: "tool_result", name: data.name || "tool", detail: data.content || "", isError: Boolean(data.is_error) });
    renderTranscript();
  } else if (event === "approval_required" || event === "approval_resolved") {
    swallow(refreshInbox());
  } else if (event === "handoff_required") {
    c.running = false;
    c.thread = { ...(c.thread || {}), status: "handoff_required", handoff_note: data.note || "" };
    state.composer.setRunning(false);
    renderTranscript();
    swallow(refreshHandoffs());
  } else if (event === "bot_role_updated") {
    const room = data.room_id ? getRoomById(data.room_id) : null;
    c.events.push({ name: "bot_role_updated", text: `@${data.name || "bot"} is now ${data.role || "updated"}${room ? ` in #${room.name}` : ""}` });
    renderTranscript();
  } else if (event === "done") {
    c.running = false;
    swallow(loadThreadMessages(c));
    swallow(refreshStats());
    swallow(refreshHandoffs());
  } else if (event === "error") {
    c.running = false;
    c.errors.push({ title: "Turn failed", detail: data.message || "Unknown error" });
    state.composer.setRunning(false);
    renderTranscript();
  }
}

// ---- Today aside (Chief)
function renderAside() {
  const aside = $("aside");
  if (state.route.name !== "chief") return;
  aside.setAttribute("aria-label", "Today");
  const link = (href, label, value, cls) => el("a", { className: "row", attrs: { href } }, [el("span", { text: label }), el("span", { className: cls, text: String(value) })]);
  const approvals = state.approvals.length;
  const secs = [
    el("section", {}, [
      el("h2", { text: "Needs you" }),
      link("#/inbox", "Approvals", approvals, approvals ? "count-warn" : "count"),
      link("#/inbox", "Drafts to review", state.drafts.length, "count"),
      link("#/bots", "Handoffs", state.handoffCount, state.handoffCount ? "count-warn" : "count"),
    ]),
  ];
  const s = state.stats;
  if (s) {
    // /v1/stats is global and all-time; budgets are per group, so no "of $X budget" bar here.
    const spend = el("section", {}, [
      el("h2", { text: "Spend" }),
      el("div", { className: "spend" }, [
        el("span", { className: "amt", text: fmtUsd(s.estimated_usd) }),
        el("span", { className: "of", text: "all-time estimate" }),
      ]),
    ]);
    spend.appendChild(el("div", { className: "row small" }, [el("span", { text: "Prompt cache hit" }), el("span", { className: "v", text: `${Math.round(Number(s.cache_hit_pct || 0))}%` })]));
    if (typeof s.input_tokens === "number") {
      spend.appendChild(el("div", { className: "row small" }, [el("span", { text: "Tokens" }), el("span", { className: "v", text: fmtCount(Number(s.input_tokens || 0) + Number(s.output_tokens || 0)) })]));
    }
    secs.push(spend);
  }
  if (state.recent.length) {
    secs.push(el("section", {}, [
      el("h2", { text: "Recent" }),
      ...state.recent.map((r) => el("div", { className: "recent-item" }, [el("b", { text: r.label }), ` ${r.text}`])),
    ]));
  }
  aside.replaceChildren(...secs);
}

// ============================================================ Room view
function renderRoomHeader() {
  const c = state.chat;
  if (!c || c.kind !== "room" || !c.detail) return;
  const room = c.detail.room;
  const grp = room.group_id ? getGroupById(room.group_id) : null;
  c.roomName = room.name;
  const pauseBtn = el("button", { type: "button", className: "sel btn", attrs: { "aria-pressed": room.paused ? "true" : "false" } }, [icon(room.paused ? "play" : "pause", 14), room.paused ? "Resume" : "Pause"]);
  pauseBtn.addEventListener("click", () => toggleRoomPause(c));
  setHead(`#${room.name}`, { ruled: true, prefix: grp ? `${grp.name}/` : "", sub: room.purpose || "", actions: [pauseBtn] });
  const slot = document.getElementById("room-paused-note");
  if (slot) slot.remove();
  if (room.paused) {
    const note = el("div", { id: "room-paused-note", className: "card", attrs: { role: "status" } }, [
      el("div", { className: "card-head" }, [el("span", { className: "dot warn", attrs: { "aria-hidden": "true" } }), el("span", { className: "muted", text: "Room paused. Bots will not take new turns until you resume." })]),
    ]);
    note.style.margin = "16px 32px 0";
    $("main-head").after(note);
  }
  renderRoomAside();
}

function renderRoomAside() {
  const c = state.chat;
  const aside = $("aside");
  if (!c || c.kind !== "room" || !c.detail) return;
  aside.setAttribute("aria-label", "Members");
  const members = c.detail.members || [];
  const inRoom = new Set(members.map((m) => m.bot_id));
  const candidates = state.bots.filter((b) => !inRoom.has(b.id));
  const sel = el("select", { className: "sel-input", attrs: { "aria-label": "Add member" } }, candidates.map((b) => el("option", { value: b.id, text: `@${b.name} (${b.role})` })));
  const add = el("button", { type: "button", className: "btn btn-sm", text: "Add" });
  add.addEventListener("click", async () => {
    if (!sel.value) return;
    try {
      await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/members`, { method: "POST", body: { bot: sel.value } });
      await reloadRoomDetail(c);
      showToast("Member added");
    } catch (err) { showToast(err.message, "error"); }
  });
  const secs = [
    el("section", {}, [
      el("h2", { text: "Members" }),
      ...members.map((m) => {
        const bot = getBotById(m.bot_id);
        return el("div", { className: "member-row" }, [
          el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: (bot ? bot.name : "?").charAt(0).toUpperCase() }),
          el("div", { className: "who" }, [
            el("span", { className: "n", text: `@${bot ? bot.name : m.bot_id}` }),
            el("span", { className: "role", text: c.detail.room.lead_bot_id === m.bot_id ? `${m.role} · lead` : m.role }),
          ]),
        ]);
      }),
      members.length === 0 ? el("div", { className: "empty", text: "No members yet." }) : null,
    ]),
  ];
  if (candidates.length) secs.push(el("section", {}, [el("h2", { text: "Add member" }), el("div", { className: "toolbar" }, [sel, add])]));
  aside.replaceChildren(...secs);
}

async function reloadRoomDetail(c) {
  const detail = await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}`);
  if (state.chat !== c) return;
  c.detail = detail;
  renderRoomHeader();
}

async function loadRoomMessages(c) {
  const res = await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/messages?limit=120`);
  if (state.chat !== c) return;
  c.messages = res.messages || [];
  c.pending = [];
  renderTranscript();
}

async function viewRoom(token, roomId, soft) {
  if (!roomId) { window.location.hash = "#/rooms"; return; }
  const composer = mountChat(null, {
    placeholder: "Message room",
    label: "Message room",
    hint: "@mention a bot to wake it. Use /role <bot> <role> to set a role directly.",
    mentions: true,
    onSend: (text) => sendRoomMessage(text),
    onCancel: () => {},
  });
  const known = getRoomById(roomId);
  const c = newChat("room", { roomId, roomName: known ? known.name : "room" });
  state.chat = c;
  const aside = $("aside");
  aside.classList.remove("hidden");
  aside.replaceChildren();
  const detail = await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}`);
  if (token !== state.routeToken) return;
  c.detail = detail;
  composer.textarea.placeholder = `Message #${detail.room.name}`;
  renderRoomHeader();
  await loadRoomMessages(c);
  if (token !== state.routeToken) return;
  connectRoomStream(c);
  composer.textarea.focus();
}

async function sendRoomMessage(content) {
  const c = state.chat;
  if (!c || c.kind !== "room") return;
  c.errors = [];
  c.pending.push(content);
  renderTranscript();
  try {
    await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/messages`, { method: "POST", body: { content } });
  } catch (err) {
    c.errors.push({ title: "Could not send", detail: err.message });
    showToast(err.message, "error");
  }
  await swallow(loadRoomMessages(c));
  renderTranscript();
}

async function toggleRoomPause(c) {
  const next = !(c.detail && c.detail.room && c.detail.room.paused);
  try {
    await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/pause`, { method: "POST", body: { paused: next } });
    await reloadRoomDetail(c);
    await refreshGroupsAndRooms();
  } catch (err) { showToast(err.message, "error"); }
}

function connectRoomStream(c) {
  stopStream();
  const ac = new AbortController();
  state.streamSseAbort = ac;
  (async () => {
    try {
      await connectSSE(`/v1/rooms/${encodeURIComponent(c.roomId)}/stream`, ({ event, data }) => {
        if (state.chat !== c || event === "ready") return;
        const t = (data && data.event_type) || event;
        const p = (data && data.payload) || {};
        if (t === "room_message" || t === "done") swallow(loadRoomMessages(c));
        else if (t === "room_paused" || t === "room_resumed" || t === "room_member_added") swallow(reloadRoomDetail(c));
        else if (t === "approval_required" || t === "approval_resolved") swallow(refreshInbox());
        else if (t === "bot_role_updated") {
          c.events.push({ name: "bot_role_updated", text: `@${p.name || "bot"} is now ${p.role || "updated"} in #${c.roomName}` });
          renderTranscript();
        } else if (t === "error") {
          c.errors.push({ title: "Room turn failed", detail: p.message || "Room turn error" });
          renderTranscript();
        }
      }, ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) console.warn("Room SSE ended:", err);
    }
  })();
}

// ============================================================ shared view helpers
function mountView(narrow = false) {
  const v = el("div", { className: `view${narrow ? " narrow" : ""}` });
  const scroll = $("main-scroll");
  scroll.replaceChildren(v);
  scroll.scrollTop = 0;
  return v;
}

function groupSelect(onChange, { includeNone = false } = {}) {
  const sel = el("select", { className: "sel-input", attrs: { "aria-label": "Group" } });
  if (includeNone) sel.appendChild(el("option", { value: "", text: "(Ungrouped)" }));
  for (const g of state.groups) sel.appendChild(el("option", { value: g.id, text: g.name }));
  if (state.selectedGroupId && !includeNone) sel.value = state.selectedGroupId;
  sel.addEventListener("change", () => { if (!includeNone) state.selectedGroupId = sel.value; onChange(sel.value); });
  return sel;
}

function fieldRow(label, control, hint) {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 8)}`;
  control.id = id;
  return el("div", { className: "field-row" }, [el("label", { text: label, attrs: { for: id } }), control, hint ? el("div", { className: "hint", text: hint }) : null]);
}

function btn(label, cls, onClick) {
  return el("button", { type: "button", className: `btn ${cls || ""}`.trim(), text: label, onClick });
}

// ============================================================ Inbox
async function viewInbox() {
  setHead("Inbox", { actions: [btn("Refresh", "sel btn-quiet", () => swallow(refreshInbox()))] });
  const v = mountView(true);
  v.id = "inbox-body";
  await refreshInbox();
}

function renderInboxBody() {
  const v = document.getElementById("inbox-body");
  if (!v) return;
  const section = (title, count, kids, emptyText) => el("section", { className: "stack" }, [
    el("h2", { className: "section-title" }, [title, el("span", { className: "n", text: String(count) })]),
    ...(kids.length ? kids : [el("div", { className: "empty", text: emptyText })]),
  ]);
  const approvals = state.approvals.map((a) => {
    const card = approvalCardNode(a);
    return card;
  });
  const drafts = state.drafts.map((d) => el("div", { className: "card" }, [
    el("div", { className: "card-head" }, [el("strong", { text: d.title || d.kind }), el("span", { className: "tag", text: d.kind }), el("span", { className: "spacer faint", text: fmtTime(d.created_at) })]),
    el("pre", { className: "block", text: d.body || d.action_payload_json || "" }),
    el("div", { className: "actions", attrs: { style: "display:flex;gap:8px" } }, [
      btn("Mark executed", "btn-primary", () => executeDraft(d.id)),
      btn("Discard", "btn-quiet", () => discardDraft(d.id)),
    ]),
    el("div", { className: "note faint", text: "Executing a draft records it as executed; it does not run anything." }),
  ]));
  const audit = state.auditLog.map((row) => el("div", { className: "card" }, [
    el("div", { className: "card-head" }, [el("strong", { className: "mono", text: row.event_type }), el("span", { className: "faint", text: `${row.actor}` }), el("span", { className: "spacer faint", text: row.created_at || "" })]),
    el("pre", { className: "block", text: row.detail_json || "{}" }),
  ]));
  v.replaceChildren(
    section("Approvals", state.approvals.length, approvals, "No pending approvals."),
    section("Drafts", state.drafts.length, drafts, "No pending drafts."),
    section("Audit log", state.auditLog.length, audit, "No audit entries recorded."),
  );
}

async function executeDraft(id) {
  try { await apiRequest(`/v1/drafts/${encodeURIComponent(id)}/execute`, { method: "POST" }); showToast("Draft marked executed"); await refreshInbox(); }
  catch (err) { showToast(err.message, "error"); }
}
async function discardDraft(id) {
  try { await apiRequest(`/v1/drafts/${encodeURIComponent(id)}`, { method: "DELETE" }); showToast("Draft discarded"); await refreshInbox(); }
  catch (err) { showToast(err.message, "error"); }
}

// ============================================================ Tasks
async function viewTasks() {
  const sel = groupSelect(() => swallow(refreshTasks()));
  setHead("Tasks", { actions: [sel, btn("Refresh", "sel btn-quiet", () => swallow(refreshTasks())), btn("New task", "btn-primary", () => toggleNewTask())] });
  const v = mountView();
  v.appendChild(el("div", { id: "new-task-slot" }));
  v.appendChild(el("div", { className: "kanban", id: "kanban" }));
  if (!state.groups.length) { v.appendChild(el("div", { className: "empty", text: "Create or spawn a group to start a task board." })); return; }
  await refreshTasks();
}

function toggleNewTask() {
  const slot = document.getElementById("new-task-slot");
  if (!slot) return;
  if (slot.firstChild) { clearEl(slot); return; }
  if (!state.selectedGroupId) { showToast("Create or select a group first", "warn"); return; }
  const title = el("input", { type: "text", attrs: { placeholder: "Title", required: true } });
  const desc = el("input", { type: "text", attrs: { placeholder: "Description (optional)" } });
  const assignee = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(Unassigned)" }), ...state.bots.map((b) => el("option", { value: b.id, text: `@${b.name} (${b.role})` }))]);
  const room = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(No room)" }), ...state.rooms.filter((r) => r.group_id === state.selectedGroupId).map((r) => el("option", { value: r.id, text: `#${r.name}` }))]);
  const status = el("select", { className: "sel-input" }, KANBAN_COLUMNS.map((c) => el("option", { value: c.apiStatus, text: c.label })));
  const form = el("form", { className: "card" }, [
    el("div", { className: "form-grid" }, [fieldRow("Title", title), fieldRow("Description", desc), el("div", { className: "toolbar" }, [assignee, room, status])]),
    el("div", { className: "form-actions" }, [btn("Cancel", "btn-quiet", () => clearEl(slot)), el("button", { type: "submit", className: "btn btn-primary", text: "Create task" })]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = { group: state.selectedGroupId, title: title.value.trim(), description: desc.value.trim(), status: status.value };
    if (assignee.value) payload.assignee = assignee.value;
    if (room.value) payload.room = room.value;
    try {
      await apiRequest("/v1/tasks", { method: "POST", body: payload });
      clearEl(slot);
      await refreshTasks();
      showToast("Task created");
    } catch (err) { showToast(err.message, "error"); }
  });
  slot.appendChild(form);
  title.focus();
}

function renderKanban() {
  const board = document.getElementById("kanban");
  if (!board) return;
  board.replaceChildren(...KANBAN_COLUMNS.map((col) => {
    const tasks = state.tasks.filter((t) => normalizeTaskColumnKey(t.status) === col.key);
    const cards = tasks.map((t) => {
      const assignee = t.assignee_bot_id ? getBotById(t.assignee_bot_id) : null;
      const deps = Array.isArray(t.depends_on) ? t.depends_on.length : 0;
      const actions = [];
      if (col.next) actions.push(btn(`${col.nextLabel} →`, "btn-sm", () => advanceTask(t.id, col.next)));
      if (col.key !== "blocked" && col.key !== "done") actions.push(btn("Block", "btn-sm btn-quiet", () => advanceTask(t.id, "blocked")));
      return el("article", { className: "task-card" }, [
        el("div", { className: "t", text: t.title }),
        t.description ? el("div", { className: "d", text: t.description }) : null,
        el("div", { className: "m" }, [el("span", { text: assignee ? `@${assignee.name}` : "unassigned" }), deps ? el("span", { text: `deps:${deps}` }) : null, t.git_branch ? el("span", { text: t.git_branch }) : null]),
        actions.length ? el("div", { className: "a" }, actions) : null,
      ]);
    });
    return el("section", { className: "kanban-col" }, [
      el("div", { className: "kanban-head" }, [el("span", { text: col.label }), el("span", { text: String(tasks.length) })]),
      ...cards,
    ]);
  }));
}

async function advanceTask(id, status) {
  try {
    await apiRequest(`/v1/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } });
    await refreshTasks();
    showToast(`Task moved to ${status.replace(/_/g, " ")}`);
  } catch (err) { showToast(err.message, "error"); }
}

// ============================================================ Rooms (groups + rooms list)
async function viewRooms() {
  setHead("Rooms", { actions: [
    btn("Spawn blueprint", "sel", () => openSpawnModal()),
    btn("New group", "sel", () => openGroupModal()),
    btn("New room", "btn-primary", () => openRoomModal()),
  ] });
  await refreshGroupsAndRooms();
  const v = mountView(true);
  const roomLine = (r) => el("a", { className: "room-line", attrs: { href: `#/room/${encodeURIComponent(r.id)}` } }, [
    el("span", { className: "faint", text: "#" }), el("span", { text: r.name }),
    r.paused ? el("span", { className: "tag warn", text: "paused" }) : null,
    el("span", { className: "purpose", text: r.purpose || "" }),
  ]);
  for (const g of state.groups) {
    const rooms = state.rooms.filter((r) => r.group_id === g.id);
    v.appendChild(el("section", { className: "card" }, [
      el("div", { className: "card-head" }, [
        el("strong", { text: g.name }),
        g.blueprint ? el("span", { className: "tag", text: g.blueprint }) : null,
        typeof g.budget_usd_limit === "number" ? el("span", { className: "tag", text: `budget ${fmtUsd(g.budget_usd_limit)}` }) : null,
        el("a", { className: "spacer note", text: "Task board →", attrs: { href: "#/tasks" }, onClick: () => { state.selectedGroupId = g.id; } }),
      ]),
      g.description ? el("div", { className: "note", text: g.description }) : null,
      g.repo_path ? el("div", { className: "mono note", text: g.repo_path }) : null,
      ...(rooms.length ? rooms.map(roomLine) : [el("div", { className: "empty", text: "No rooms in this group." })]),
    ]));
  }
  const loose = state.rooms.filter((r) => !r.group_id);
  if (loose.length) v.appendChild(el("section", { className: "card" }, [el("div", { className: "card-head" }, [el("strong", { text: "Ungrouped" })]), ...loose.map(roomLine)]));
  if (!state.groups.length && !loose.length) v.appendChild(el("div", { className: "empty", text: "No groups or rooms yet. Spawn a blueprint to start." }));
}

// ============================================================ Bots
async function viewBots() {
  setHead("Bots", { actions: [btn("Switch models", "sel", () => openModelSwitcher("all")), btn("New bot", "btn-primary", () => openBotModal())] });
  await refreshBots();
  const v = mountView();
  const grid = el("div", { className: "grid-2" });
  const list = el("div", { className: "list-pane", attrs: { role: "listbox", "aria-label": "Bots" } });
  const detail = el("div", { className: "stack", id: "bot-detail" });
  for (const b of state.bots) {
    const item = el("button", { type: "button", className: "sel list-item", attrs: { role: "option", "aria-current": b.id === state.selectedBotId ? "true" : null, "data-bot": b.id } }, [
      el("span", { text: b.display_name || b.name }), el("span", { className: "meta", text: b.role }),
    ]);
    item.addEventListener("click", () => {
      state.selectedBotId = b.id;
      for (const x of list.children) x.setAttribute("aria-current", x.dataset.bot === b.id ? "true" : "false");
      renderBotDetail();
    });
    list.appendChild(item);
  }
  grid.append(list, detail);
  v.appendChild(grid);
  await renderBotDetail();
}

async function renderBotDetail() {
  const host = document.getElementById("bot-detail");
  const bot = getBotById(state.selectedBotId);
  if (!host) return;
  if (!bot) { host.replaceChildren(el("div", { className: "empty", text: "No bots registered." })); return; }
  const fact = (k, val) => val ? el("div", { className: "fact" }, [el("span", { className: "faint", text: k }), el("span", { className: "mono", text: String(val) })]) : null;
  const switchBtn = btn("Switch model", "sel btn-sm", () => openModelSwitcher("bot", bot.id));
  const soul = el("textarea", { className: "field code", attrs: { rows: 14, "aria-label": "SOUL.md" } });
  const mem = el("textarea", { className: "field code", attrs: { rows: 14, "aria-label": "MEMORY.md" } });
  const status = el("span", { className: "note", id: "bot-profile-status" });
  const save = btn("Save profile", "btn-primary", async () => {
    try {
      const res = await apiRequest(`/v1/bots/${encodeURIComponent(bot.id)}/profile`, { method: "PUT", body: { soul: soul.value, memory: mem.value } });
      if (res.soul !== undefined) soul.value = res.soul;
      if (res.memory !== undefined) mem.value = res.memory;
      status.textContent = res.redacted ? "Saved (secrets redacted)" : "Saved";
      showToast("Bot profile saved");
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
  });
  host.replaceChildren(
    el("div", { className: "card" }, [
      el("div", { className: "card-head" }, [el("strong", { text: `@${bot.name}` }), el("span", { className: "tag", text: bot.role }), el("span", { className: "spacer" }, [switchBtn])]),
      fact("model", bot.model), fact("fast model", bot.fast_model),
      fact("fallbacks", (bot.fallback_models || []).join(", ")),
      fact("engine", bot.engine), fact("toolset", bot.toolset), fact("approval policy", bot.approval_policy), fact("workspace", bot.workspace_path),
    ]),
    el("div", { className: "stack" }, [el("h2", { className: "section-title", text: "SOUL.md" }), soul]),
    el("div", { className: "stack" }, [el("h2", { className: "section-title", text: "MEMORY.md" }), mem]),
    el("div", { className: "toolbar" }, [save, status]),
    el("div", { className: "stack", id: "bot-skills" }, [el("h2", { className: "section-title", text: "Learned skills" })]),
  );
  try {
    const prof = await apiRequest(`/v1/bots/${encodeURIComponent(bot.id)}/profile`);
    soul.value = prof.soul || "";
    mem.value = prof.memory || "";
  } catch (err) { showToast(err.message, "error"); }
  await loadBotSkills();
}

async function loadBotSkills() {
  const host = document.getElementById("bot-skills");
  const botId = state.selectedBotId;
  if (!host || !botId) return;
  const res = await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/skills`);
  const skills = res.skills || [];
  const kids = [el("h2", { className: "section-title" }, ["Learned skills", el("span", { className: "n", text: String(skills.length) })])];
  if (!skills.length) kids.push(el("div", { className: "empty", text: "No distilled skills yet for this bot." }));
  for (const sk of skills) {
    const slug = skillSlugFromSummary(sk);
    kids.push(el("div", { className: "card" }, [
      el("div", { className: "card-head" }, [el("strong", { text: sk.name }), el("span", { className: "spacer" }, [btn("Archive", "btn-sm btn-quiet", () => archiveSkill(botId, slug))])]),
      sk.description ? el("div", { className: "note", text: sk.description }) : null,
      el("code", { className: "note", text: sk.path }),
    ]));
  }
  host.replaceChildren(...kids);
}

async function archiveSkill(botId, slug) {
  try {
    await apiRequest(`/v1/bots/${encodeURIComponent(botId)}/skills/${encodeURIComponent(slug)}/archive`, { method: "POST" });
    showToast(`Archived skill '${slug}'`);
    await loadBotSkills();
  } catch (err) { showToast(err.message, "error"); }
}

// ============================================================ Blackboard (+ USER.md)
async function viewBlackboard() {
  const sel = groupSelect(() => { state.selectedBbDoc = null; swallow(loadBlackboardDocs()); });
  setHead("Blackboard", { actions: [sel] });
  const v = mountView();
  v.appendChild(el("div", { className: "grid-2" }, [
    el("div", { className: "stack" }, [
      el("div", { className: "list-pane", id: "bb-docs", attrs: { role: "listbox", "aria-label": "Documents" } }),
      el("form", { id: "bb-new-doc", className: "toolbar" }, [el("input", { type: "text", id: "bb-new-name", attrs: { placeholder: "NEW_DOC.md", "aria-label": "New document name" } }), el("button", { type: "submit", className: "btn btn-sm", text: "Add" })]),
    ]),
    el("div", { className: "stack bb-editor", id: "bb-editor" }),
  ]));
  v.appendChild(el("section", { className: "stack", id: "user-md" }));
  $("bb-new-doc").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("bb-new-name").value.trim();
    if (!state.selectedGroupId || !name) return;
    try {
      await apiRequest(`/v1/groups/${encodeURIComponent(state.selectedGroupId)}/blackboard/${encodeURIComponent(name)}`, { method: "PUT", body: { content: `# ${name}\n\n`, actor: "user" } });
      state.selectedBbDoc = name;
      $("bb-new-name").value = "";
      await loadBlackboardDocs();
      showToast(`Created ${name}`);
    } catch (err) { showToast(err.message, "error"); }
  });
  await Promise.all([loadBlackboardDocs(), loadUserMemory()]);
}

async function loadBlackboardDocs() {
  const list = document.getElementById("bb-docs");
  const editor = document.getElementById("bb-editor");
  if (!list) return;
  const gid = state.selectedGroupId;
  if (!gid) { list.replaceChildren(); editor.replaceChildren(el("div", { className: "empty", text: "Create or spawn a group first." })); return; }
  const res = await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard`);
  const docs = res.docs || [];
  if (!docs.some((d) => d.name === state.selectedBbDoc)) state.selectedBbDoc = docs.length ? docs[0].name : null;
  list.replaceChildren(...docs.map((d) => {
    const b = el("button", { type: "button", className: "sel list-item", attrs: { role: "option", "aria-current": d.name === state.selectedBbDoc ? "true" : null } }, [
      el("span", { className: "mono", text: d.name }), d.locked ? el("span", { className: "meta", text: "locked" }) : null,
    ]);
    b.addEventListener("click", () => { state.selectedBbDoc = d.name; for (const x of list.children) x.setAttribute("aria-current", x === b ? "true" : "false"); swallow(showBlackboardDoc(gid, d.name)); });
    return b;
  }));
  if (state.selectedBbDoc) await showBlackboardDoc(gid, state.selectedBbDoc);
  else editor.replaceChildren(el("div", { className: "empty", text: "No documents in this group yet." }));
}

async function showBlackboardDoc(gid, name) {
  const editor = document.getElementById("bb-editor");
  const doc = await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(name)}`);
  const ta = el("textarea", { className: "field code", value: doc.content || "", attrs: { "aria-label": `${doc.name} content` } });
  ta.rows = 18;
  const status = el("span", { className: "note" });
  const save = btn("Save", "btn-primary", async () => {
    try {
      await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(name)}`, { method: "PUT", body: { content: ta.value, actor: "user" } });
      showToast("Document saved");
      await showBlackboardDoc(gid, name);
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
  });
  const lock = btn(doc.locked ? "Unlock" : "Lock", "sel", async () => {
    try {
      await apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard/${encodeURIComponent(name)}/lock`, { method: "POST", body: { locked: !doc.locked, actor: "user" } });
      await loadBlackboardDocs();
    } catch (err) { showToast(err.message, "error"); }
  });
  editor.replaceChildren(
    el("div", { className: "card-head" }, [
      el("strong", { className: "mono", text: doc.name }),
      doc.locked ? el("span", { className: "tag warn", text: "Locked · read-only for bots" }) : null,
      el("span", { className: "faint mono", text: `v${doc.version || 1}${doc.updated_by ? ` · ${doc.updated_by}` : ""}` }),
      el("span", { className: "spacer toolbar" }, [lock, save]),
    ]),
    ta, status,
  );
}

async function loadUserMemory() {
  const host = document.getElementById("user-md");
  if (!host) return;
  const res = await apiRequest("/v1/memory/user");
  const ta = el("textarea", { className: "field code", value: res.content || "", attrs: { rows: 8, "aria-label": "USER.md" } });
  const status = el("span", { className: "note" });
  const save = btn("Save USER.md", "", async () => {
    try {
      const r = await apiRequest("/v1/memory/user", { method: "PUT", body: { content: ta.value } });
      ta.value = r.content || ta.value;
      status.textContent = r.redacted ? "Saved (secrets redacted)" : "Saved";
      showToast(r.redacted ? "USER.md saved with secret redaction" : "USER.md saved");
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
  });
  host.replaceChildren(
    el("h2", { className: "section-title", text: "Shared user memory (USER.md)" }),
    el("div", { className: "note", text: "Visible to every bot. Editable; secrets are redacted on save." }),
    ta, el("div", { className: "toolbar" }, [save, status]),
  );
}

// ============================================================ Standup
async function viewStandup() {
  const sel = el("select", { className: "sel-input", attrs: { "aria-label": "Standup scope" } }, [el("option", { value: "", text: "All groups" }), ...state.groups.map((g) => el("option", { value: g.id, text: g.name }))]);
  sel.addEventListener("change", () => swallow(loadStandup(sel.value)));
  setHead("Standup", { actions: [sel, btn("Refresh", "sel btn-quiet", () => swallow(loadStandup(sel.value)))] });
  mountView(true).id = "standup-body";
  await loadStandup("");
}

async function loadStandup(groupId) {
  const rep = await apiRequest(groupId ? `/v1/groups/${encodeURIComponent(groupId)}/standup` : "/v1/standup");
  const v = document.getElementById("standup-body");
  if (!v) return;
  const stat = (k, val) => el("div", { className: "stat" }, [el("span", { className: "k", text: k }), el("span", { className: "v", text: String(val) })]);
  v.replaceChildren(
    el("div", { className: "stats-grid" }, [
      stat("Done", rep.tasks_done ?? 0), stat("In progress", rep.tasks_in_progress ?? 0), stat("Blocked", rep.tasks_blocked ?? 0),
      stat("Pending approvals", rep.pending_approvals ?? 0), stat("Pending drafts", rep.pending_drafts ?? 0),
      stat("Cache hit", `${Number(rep.cache_hit_pct || 0).toFixed(1)}%`), stat("Spend", fmtUsd(rep.estimated_usd)),
    ]),
    el("pre", { className: "block", text: rep.markdown || "" }),
  );
}

// ============================================================ Telemetry
async function viewTelemetry() {
  setHead("Telemetry", { actions: [btn("Refresh", "sel btn-quiet", () => swallow(renderRoute(true)))] });
  const v = mountView();
  const s = await apiRequest("/v1/stats");
  state.stats = s;
  const stat = (k, val) => el("div", { className: "stat" }, [el("span", { className: "k", text: k }), el("span", { className: "v", text: String(val) })]);
  v.appendChild(el("div", { className: "stats-grid" }, [
    stat("Estimated spend", fmtUsd(s.estimated_usd)), stat("Prompt cache hit", `${Number(s.cache_hit_pct || 0).toFixed(1)}%`),
    stat("Input tokens", fmtCount(s.input_tokens)), stat("Output tokens", fmtCount(s.output_tokens)),
    stat("Cache read tokens", fmtCount(s.cache_read_tokens)), stat("Cache write tokens", fmtCount(s.cache_write_tokens)),
    stat("Messages", s.message_count ?? 0),
  ]));
  v.appendChild(el("div", { className: "note faint", text: "All-time totals across every bot, not per session." }));
  const per = await Promise.all(state.bots.map((b) => apiRequest(`/v1/stats?bot_id=${encodeURIComponent(b.id)}`).catch(() => null)));
  const rows = state.bots.map((b, i) => ({ b, s: per[i] })).filter((r) => r.s);
  if (rows.length) {
    const td = (t, cls) => el("td", { className: cls || "", text: t });
    v.appendChild(el("section", { className: "stack" }, [
      el("h2", { className: "section-title", text: "By bot" }),
      el("table", { className: "tbl" }, [
        el("thead", {}, [el("tr", {}, [el("th", { text: "Bot" }), el("th", { className: "num", text: "Spend" }), el("th", { className: "num", text: "In" }), el("th", { className: "num", text: "Out" }), el("th", { className: "num", text: "Cache" }), el("th", { className: "num", text: "Msgs" })])]),
        el("tbody", {}, rows.map((r) => el("tr", {}, [td(`@${r.b.name}`), td(fmtUsd(r.s.estimated_usd), "num"), td(fmtCount(r.s.input_tokens), "num"), td(fmtCount(r.s.output_tokens), "num"), td(`${Number(r.s.cache_hit_pct || 0).toFixed(0)}%`, "num"), td(String(r.s.message_count ?? 0), "num")]))),
      ]),
    ]));
  }
}

// ============================================================ modals
let modalReturnFocus = null;

function closeModalsSilently() {
  $("modal-root").replaceChildren();
  if (modalReturnFocus && document.contains(modalReturnFocus)) modalReturnFocus.focus();
  modalReturnFocus = null;
}

function openDialog({ title, sub, body, onClose, narrow = true, nav = null }) {
  modalReturnFocus = document.activeElement;
  const close = () => { closeModalsSilently(); if (onClose) onClose(); };
  const closeBtn = el("button", { type: "button", className: "sel icon-btn", attrs: { "aria-label": "Close" }, title: "Close", onClick: close }, [icon("close")]);
  const head = el("header", { className: "dialog-head" }, [el("div", {}, [el("h2", { id: "dlg-title", text: title }), sub ? el("p", { text: sub }) : null]), closeBtn]);
  const bodyEl = el("div", { className: "dialog-body" }, [body]);
  const dialog = el("div", { className: `dialog${narrow ? " narrow" : ""}`, attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "dlg-title" } });
  if (nav) dialog.append(nav, el("div", { className: "dialog-col" }, [head, bodyEl]));
  else dialog.append(head, bodyEl);
  const scrim = el("div", { className: "scrim" }, [dialog]);
  scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) close(); });
  $("modal-root").replaceChildren(scrim);
  const first = dialog.querySelector(".dialog-body input, .dialog-body select, .dialog-body textarea, .dialog-body button");
  if (first) first.focus();
  return { close, bodyEl, head, dialog };
}

function formDialog({ title, sub, fields, submitLabel, onSubmit }) {
  const form = el("form", { className: "form-grid" }, fields);
  const dlg = openDialog({ title, sub, body: form });
  form.appendChild(el("div", { className: "form-actions" }, [btn("Cancel", "btn-quiet", dlg.close), el("button", { type: "submit", className: "btn btn-primary", text: submitLabel })]));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await onSubmit(dlg); } catch (err) { showToast(err.message, "error"); }
  });
  return dlg;
}

function openSpawnModal() {
  const name = el("input", { type: "text", attrs: { required: true, placeholder: "payments" } });
  const bp = el("input", { type: "text", value: BUILTIN_BLUEPRINTS[0], attrs: { list: "bp-list", required: true } });
  const dl = el("datalist", { id: "bp-list" }, BUILTIN_BLUEPRINTS.map((b) => el("option", { value: b })));
  const repo = el("input", { type: "text", attrs: { placeholder: "~/code/payments (optional)" } });
  formDialog({
    title: "Spawn blueprint", sub: "Create a group with rooms, bots, and blackboard docs from a blueprint.", submitLabel: "Spawn",
    fields: [fieldRow("Group name", name), el("div", {}, [fieldRow("Blueprint", bp, "Built-in: fullstack-squad, research-desk, security-audit. Custom TOML files in the Flora home blueprints folder also work."), dl]), fieldRow("Repository path", repo)],
    onSubmit: async (dlg) => {
      const body = { name: name.value.trim(), blueprint: bp.value.trim() };
      if (repo.value.trim()) body.repo_path = repo.value.trim();
      const res = await apiRequest("/v1/groups/spawn", { method: "POST", body });
      dlg.close();
      if (res.group && res.group.id) state.selectedGroupId = res.group.id;
      await Promise.all([refreshBots(), refreshGroupsAndRooms()]);
      if (state.route.name === "rooms") await renderRoute(true);
      showToast(`Spawned ${body.blueprint} group '${body.name}'`);
    },
  });
}

function openGroupModal() {
  const name = el("input", { type: "text", attrs: { required: true } });
  const desc = el("input", { type: "text" });
  const repo = el("input", { type: "text", attrs: { placeholder: "(optional)" } });
  formDialog({
    title: "New group", submitLabel: "Create group",
    fields: [fieldRow("Name", name), fieldRow("Description", desc), fieldRow("Repository path", repo)],
    onSubmit: async (dlg) => {
      const res = await apiRequest("/v1/groups", { method: "POST", body: { name: name.value.trim(), description: desc.value.trim(), repo_path: repo.value.trim() || null } });
      dlg.close();
      if (res.group && res.group.id) state.selectedGroupId = res.group.id;
      await refreshGroupsAndRooms();
      if (state.route.name === "rooms") await renderRoute(true);
      showToast(`Created group '${name.value.trim()}'`);
    },
  });
}

function openRoomModal() {
  const grp = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(Ungrouped)" }), ...state.groups.map((g) => el("option", { value: g.id, text: g.name }))]);
  if (state.selectedGroupId) grp.value = state.selectedGroupId;
  const name = el("input", { type: "text", attrs: { required: true } });
  const purpose = el("input", { type: "text" });
  const lead = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(None)" }), ...state.bots.map((b) => el("option", { value: b.id, text: `@${b.name} (${b.role})` }))]);
  formDialog({
    title: "New room", submitLabel: "Create room",
    fields: [fieldRow("Group", grp), fieldRow("Name", name), fieldRow("Purpose", purpose), fieldRow("Lead bot", lead)],
    onSubmit: async (dlg) => {
      const res = await apiRequest("/v1/rooms", { method: "POST", body: { name: name.value.trim(), group_id: grp.value || null, purpose: purpose.value.trim(), lead_bot: lead.value || null } });
      dlg.close();
      await refreshGroupsAndRooms();
      showToast(`Created room #${name.value.trim()}`);
      if (res.room && res.room.id) window.location.hash = `#/room/${encodeURIComponent(res.room.id)}`;
    },
  });
}

function openBotModal() {
  const name = el("input", { type: "text", attrs: { required: true, placeholder: "api-dev" } });
  const role = el("select", { className: "sel-input" }, BOT_ROLES.map((r) => el("option", { value: r, text: r })));
  role.value = "implementer";
  const model = el("input", { type: "text", attrs: { list: "model-list", placeholder: "(default)" } });
  const dl = el("datalist", { id: "model-list" }, modelChoices().map((m) => el("option", { value: m })));
  formDialog({
    title: "New bot", submitLabel: "Create bot",
    fields: [fieldRow("Name", name), fieldRow("Role", role), el("div", {}, [fieldRow("Model", model), dl])],
    onSubmit: async (dlg) => {
      const body = { name: name.value.trim(), role: role.value };
      if (model.value.trim()) body.model = model.value.trim();
      const created = await apiRequest("/v1/bots", { method: "POST", body });
      dlg.close();
      state.selectedBotId = created.id;
      await refreshBots();
      state.selectedBotId = created.id;
      if (state.route.name === "bots") await renderRoute(true);
      showToast(`Created bot @${created.name}`);
    },
  });
}

function openModelSwitcher(scope = "bot", targetId = null) {
  const scopeSel = el("select", { className: "sel-input" }, [["bot", "One bot"], ["room", "All members of a room"], ["role", "By role"], ["all", "All bots"]].map(([v, t]) => el("option", { value: v, text: t })));
  scopeSel.value = scope;
  const target = el("select", { className: "sel-input" });
  const targetRow = fieldRow("Target", target);
  const model = el("input", { type: "text", attrs: { list: "model-list", required: true, placeholder: "provider/model or @alias" } });
  const dl = el("datalist", { id: "model-list" }, modelChoices().map((m) => el("option", { value: m })));
  const syncTargets = () => {
    clearEl(target);
    const s = scopeSel.value;
    targetRow.classList.toggle("hidden", s === "all");
    if (s === "bot") {
      for (const b of state.bots) target.appendChild(el("option", { value: b.id, text: `@${b.name} (${b.model})` }));
      target.value = targetId || state.selectedBotId || (state.bots[0] && state.bots[0].id) || "";
      const cur = getBotById(target.value);
      if (cur) model.value = cur.model || "";
    } else if (s === "room") {
      for (const r of state.rooms) target.appendChild(el("option", { value: r.id, text: `#${r.name}` }));
    } else if (s === "role") {
      for (const r of MODEL_SCOPE_ROLES) target.appendChild(el("option", { value: r, text: r }));
    }
  };
  scopeSel.addEventListener("change", () => { targetId = null; syncTargets(); });
  target.addEventListener("change", () => { if (scopeSel.value === "bot") { const b = getBotById(target.value); if (b) model.value = b.model || ""; } });
  syncTargets();
  formDialog({
    title: "Switch model", sub: "Change the model for a bot, a room's members, a role, or every bot.", submitLabel: "Apply",
    fields: [fieldRow("Scope", scopeSel), targetRow, el("div", {}, [fieldRow("Model", model), dl])],
    onSubmit: async (dlg) => {
      const m = model.value.trim();
      if (!m) return;
      const s = scopeSel.value;
      if (s === "bot") await apiRequest(`/v1/bots/${encodeURIComponent(target.value)}`, { method: "PATCH", body: { model: m } });
      else if (s === "room") await apiRequest("/v1/bots/bulk-model", { method: "POST", body: { room: target.value, model: m } });
      else if (s === "role") await apiRequest("/v1/bots/bulk-model", { method: "POST", body: { role: target.value, model: m } });
      else await apiRequest("/v1/bots/bulk-model", { method: "POST", body: { all: true, model: m } });
      dlg.close();
      await refreshBots();
      if (state.route.name === "bots") await renderRoute(true);
      showToast(`Updated model to ${m}`);
    },
  });
}

// ============================================================ settings modal
const SETTINGS_SECTIONS = [
  { key: "general", label: "General", sub: "Daemon connection for this browser." },
  { key: "appearance", label: "Appearance", sub: "How Flora looks. Stored in this browser." },
];
let settingsSection = "general";

function closeSettings() {
  closeModalsSilently();
  if (parseHash().name === "settings") window.location.hash = state.lastViewRoute && state.lastViewRoute !== "#/settings" ? state.lastViewRoute : "#/chief";
}

function openSettings(section) {
  if (section) settingsSection = section;
  const sec = SETTINGS_SECTIONS.find((s) => s.key === settingsSection) || SETTINGS_SECTIONS[0];
  const nav = el("nav", { className: "dialog-nav", attrs: { "aria-label": "Settings sections" } }, [
    el("h1", { text: "Settings" }),
    el("div", { className: "items" }, SETTINGS_SECTIONS.map((s) => el("button", { type: "button", className: "sel", text: s.label, attrs: { "aria-current": s.key === sec.key ? "true" : "false" }, onClick: () => openSettings(s.key) }))),
  ]);
  const body = sec.key === "appearance" ? settingsAppearance() : settingsGeneral();
  const dlg = openDialog({ title: sec.label, sub: sec.sub, body, narrow: false, nav, onClose: closeSettings });
  dlg.dialog.querySelector(".dialog-nav h1").id = "settings-h1";
}

function settingsGeneral() {
  const url = el("input", { type: "text", value: state.baseUrl, attrs: { placeholder: "http://127.0.0.1:7420", "aria-label": "Daemon URL", autocomplete: "off" } });
  const tok = el("input", { type: "password", value: state.token, attrs: { placeholder: "daemon.token contents", "aria-label": "Bearer token", autocomplete: "off" } });
  const status = el("div", { className: "status-line" });
  const paint = () => {
    const label = state.connection === "connected" ? "Connected" : state.connection === "auth" ? "Token required or rejected" : "Daemon unreachable";
    status.replaceChildren(el("span", { className: `dot ${state.connection === "connected" ? "ok" : state.connection === "auth" ? "warn" : "err"}` }), el("span", { text: `${label} · ${connectionHost()}` }));
  };
  paint();
  const connect = btn("Connect", "btn-primary", async () => {
    state.baseUrl = (url.value || window.location.origin).trim().replace(/\/+$/, "");
    state.token = tok.value.trim();
    localStorage.setItem(STORAGE_KEYS.baseUrl, state.baseUrl);
    localStorage.setItem(STORAGE_KEYS.token, state.token);
    await connectAndHydrate();
    paint();
  });
  const clear = btn("Clear", "", () => {
    localStorage.removeItem(STORAGE_KEYS.token);
    localStorage.removeItem(STORAGE_KEYS.baseUrl);
    state.token = "";
    state.baseUrl = window.location.origin;
    tok.value = "";
    url.value = state.baseUrl;
    if (state.globalSseAbort) state.globalSseAbort.abort();
    stopStream();
    state.connection = "auth";
    paintConnection();
    $("auth-banner").classList.remove("hidden");
    paint();
  });
  return el("div", {}, [
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("label", { text: "Daemon URL", attrs: { for: "set-url" } }), el("div", { className: "d", text: "Where florad listens. Defaults to this page's origin; the usual local address is 127.0.0.1:7420." })]), el("div", { className: "ctl" }, [Object.assign(url, { id: "set-url" })])]),
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("label", { text: "Bearer token", attrs: { for: "set-token" } }), el("div", { className: "d", text: "Contents of daemon.token on the host. Kept in this browser's local storage." })]), el("div", { className: "ctl" }, [Object.assign(tok, { id: "set-token" }), el("div", { className: "toolbar" }, [connect, clear])])]),
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("span", { className: "t", text: "Status" })]), el("div", { className: "ctl" }, [status])]),
  ]);
}

function settingsAppearance() {
  const seg = el("div", { className: "seg", attrs: { role: "group", "aria-label": "Theme" } });
  const paint = () => { for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.theme === state.theme)); };
  for (const [v, label] of [["dark", "Dark"], ["light", "Light"]]) {
    const b = el("button", { type: "button", className: "sel", text: label, attrs: { "data-theme": v, "aria-pressed": "false" } });
    b.addEventListener("click", () => { applyTheme(v); paint(); });
    seg.appendChild(b);
  }
  paint();
  return el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("span", { className: "t", text: "Theme" }), el("div", { className: "d", text: "Stored in this browser as flora.theme." })]), el("div", { className: "ctl" }, [seg])]);
}

// ============================================================ bootstrap + connection
async function connectAndHydrate() {
  try {
    await fetch(`${state.baseUrl}/v1/health`);
  } catch {
    state.connection = "offline";
    paintConnection();
    setHead("Flora");
    mountView(true).appendChild(el("p", { className: "muted", text: `Cannot reach a daemon at ${state.baseUrl}. Check the URL in Settings.` }));
    $("aside").classList.add("hidden");
    return;
  }
  if (!state.token) {
    state.connection = "auth";
    paintConnection();
    $("auth-banner").classList.remove("hidden");
    await renderRoute();
    return;
  }
  try {
    await Promise.all([refreshBots(), refreshGroupsAndRooms(), refreshStats(), refreshInbox(), refreshModels()]);
    state.connection = "connected";
    paintConnection();
    $("auth-banner").classList.add("hidden");
    startGlobalSSE();
    swallow(refreshHandoffs());
    await renderRoute();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function setupEventListeners() {
  window.addEventListener("hashchange", () => swallow(onRouteChange()));
  $("btn-new-room").addEventListener("click", () => { if (state.token) openRoomModal(); });
  $("form-quick-auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tok = $("input-quick-token").value.trim();
    if (!tok) return;
    state.token = tok;
    localStorage.setItem(STORAGE_KEYS.token, tok);
    $("input-quick-token").value = "";
    await connectAndHydrate();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("modal-root").firstChild) {
      const x = $("modal-root").querySelector('[aria-label="Close"]');
      if (x) x.click();
    }
  });
}

applyTheme(state.theme);
paintConnection();
setupEventListeners();
state.route = parseHash().name === "settings" ? { name: "chief", arg: null } : parseHash();
connectAndHydrate().then(() => { if (parseHash().name === "settings") swallow(onRouteChange()); });
// Exposed so the test constraint and external tooling can find the stream client.
window.floraConnectSSE = connectSSE;
