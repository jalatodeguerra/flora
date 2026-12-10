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
// Roles are free text in the user's own words. Only "coordinator" is reserved (chief bot).
const SELF_TOOLSETS = ["readonly", "coding", "research", "ops"];
const NO_ROLE = "no role yet";
function roleText(role) { return role && String(role).trim() ? String(role).trim() : NO_ROLE; }
// Mirrors the built-in TOML in orchestrator/blueprints.colibri (rooms, leads, members, blackboard).
const BLUEPRINTS = [
  { key: "fullstack-squad", description: "Full-stack engineering squad with #coord, #backend, #frontend, and #qa",
    rooms: [
      { name: "coord", lead: "chief", members: [["chief", "coordinator", "coordinator"]] },
      { name: "backend", lead: "api-dev", members: [["api-dev", "implementer", "coding"], ["db-dev", "implementer", "coding"], ["be-reviewer", "reviewer", "readonly"]] },
      { name: "frontend", lead: "ui-dev", members: [["ui-dev", "implementer", "coding"], ["fe-reviewer", "reviewer", "readonly"]] },
      { name: "qa", lead: "qa-bot", members: [["qa-bot", "tester", "coding"]] },
    ],
    docs: [["PROJECT.md", false], ["API_CONTRACT.md", true]] },
  { key: "research-desk", description: "Research and editorial desk with #coord, #research, and #writing",
    rooms: [
      { name: "coord", lead: "chief", members: [["chief", "coordinator", "coordinator"]] },
      { name: "research", lead: "lead-researcher", members: [["lead-researcher", "researcher", "research"], ["fact-checker", "reviewer", "readonly"]] },
      { name: "writing", lead: "writer", members: [["writer", "implementer", "coding"], ["editor", "reviewer", "readonly"]] },
    ],
    docs: [["BRIEF.md", false]] },
  { key: "security-audit", description: "Security review squad with #coord, #triage, and #audit",
    rooms: [
      { name: "coord", lead: "chief", members: [["chief", "coordinator", "coordinator"]] },
      { name: "triage", lead: "sec-lead", members: [["sec-lead", "lead", "coding"]] },
      { name: "audit", lead: "code-auditor", members: [["code-auditor", "reviewer", "readonly"], ["pentest-bot", "tester", "coding"]] },
    ],
    docs: [["THREAT_MODEL.md", true]] },
];

// Avatar letter: skip a "<group>-" prefix so payments-api-dev shows "A", not "P".
function botInitial(name) {
  const n = String(name || "?");
  const g = (state.groups || []).find((x) => x && x.name && n.startsWith(`${x.name}-`) && n.length > x.name.length + 1);
  return (g ? n.slice(g.name.length + 1) : n).charAt(0).toUpperCase();
}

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
  handoffs: [], // threads in status handoff_required, across all bots
  roomMembers: new Map(), // room id -> members, for set_role previous-role lookups
  staleNudged: new Map(), // task id -> updated_at at the time of the last stale_task_nudge event (SSE only, never stored)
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

// Layout tiers: phone (<=640) gets the app bar, drawer and sheets; compact (<=900) drops the
// right aside and turns two-pane views into list -> detail.
const phoneMQ = window.matchMedia("(max-width: 640px)");
const compactMQ = window.matchMedia("(max-width: 900px)");
const isPhone = () => phoneMQ.matches;
const isCompact = () => compactMQ.matches;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
// Keeps Tab inside `root` (dialogs, the phone drawer, aside sheets).
function trapTab(e, root) {
  if (e.key !== "Tab" || !root) return;
  const items = [...root.querySelectorAll(FOCUSABLE)].filter((n) => n.getClientRects().length > 0);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1], cur = document.activeElement;
  if (!root.contains(cur)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
}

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
  up: '<path d="M6 15l6-6 6 6"></path>',
  back: '<path d="M15 6l-6 6 6 6"></path>',
  forward: '<path d="M9 6l6 6-6 6"></path>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"></path>',
  gear: '<circle cx="12" cy="12" r="3"></circle><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"></path>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M15 4v16"></path>',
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
    swallow(refreshBots().then(() => { if (route === "bots") return refreshBotsView(); if (route === "chief") renderAside(); }));
    if (t === "models_updated") swallow(refreshModels());
  } else if (["group_created", "group_deleted", "group_spawned", "room_created", "room_paused", "room_resumed", "room_member_added", "room_member_removed"].includes(t)) {
    swallow(refreshGroupsAndRooms().then(() => {
      if (route === "rooms") renderRoute(true);
      if (route === "room") renderRoomHeader();
      if (route === "bots") return refreshBotsView();
    }));
    if (t === "group_spawned") pushRecent(p.group_name || "group", `spawned from ${p.blueprint || "blueprint"}`);
  } else if (t === "task_created" || t === "task_updated" || t === "task_unlocked") {
    if (route === "tasks") swallow(refreshTasks());
    if (route === "room" && state.chat && state.chat.kind === "room") swallow(loadRoomExtras(state.chat));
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
    if (route === "blackboard") swallow(loadBlackboardDocs({ fromEvent: true }));
    if (route === "room" && state.chat && state.chat.kind === "room") swallow(loadRoomExtras(state.chat));
    pushRecent(p.name || "Blackboard", `updated, v${p.version || "?"}${p.locked ? ", locked" : ""}`);
  } else if (t === "skill_learned" || t === "skill_archived") {
    if (route === "bots") swallow(loadBotSkills());
  } else if (t === "routine_completed") {
    swallow(refreshStats());
    pushRecent(p.name || "Routine", "completed");
  } else if (t === "done") {
    if (route === "room" && state.chat && state.chat.kind === "room") swallow(loadRoomExtras(state.chat));
    swallow(refreshStats());
    swallow(refreshHandoffs());
  } else if (t === "handoff_required") {
    swallow(refreshHandoffs());
  } else if (t === "stale_task_nudge") {
    // Only an SSE event: the daemon stores nothing for it, so the marker lasts for this page session.
    if (p.task_id) state.staleNudged.set(p.task_id, p.updated_at || "");
    if (route === "tasks") swallow(refreshTasks());
  } else if (t === "bot_role_updated") {
    if (p.room_id) state.roomMembers.delete(p.room_id);
    const rb = p.bot_id ? getBotById(p.bot_id) : null;
    pushRecent(`@${p.name || (rb && rb.name) || "bot"}`, `now ${roleChangeText(p)}`);
    if (route === "bots") swallow(refreshBotsView());
  }
}

// ============================================================ theme + connection
function applyTheme(theme) {
  const root = document.documentElement;
  // Suspend every transition for two frames so surfaces do not fade through the old palette.
  root.classList.add("theme-switching");
  state.theme = theme === "light" ? "light" : "dark";
  root.setAttribute("data-theme", state.theme);
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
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
  const chipDot = $("appbar-dot");
  if (chipDot) {
    chipDot.className = dot.className;
    let label = "offline";
    try { const u = new URL(state.baseUrl); label = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname) ? "local" : u.host; } catch { label = state.baseUrl || "unknown"; }
    $("appbar-conn-label").textContent = label;
    $("appbar-conn").title = `${connectionHost()} · ${$("conn").title}`;
  }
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
  renderNavBots();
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
    apiRequest("/v1/audit?limit=100"),
  ]);
  state.approvals = a.approvals || [];
  state.drafts = d.drafts || [];
  state.auditLog = au.entries || [];
  paintInboxBadge();
  await prefetchRoleRooms();
  if (state.route.name === "inbox") renderInboxBody();
  if (state.route.name === "chief" || state.route.name === "room") { renderTranscript(); }
  if (state.route.name === "chief") renderAside();
}

// Nav badge: pending approvals + pending drafts + handoffs. The audit log is never counted.
function paintInboxBadge() {
  const total = state.approvals.length + state.drafts.length + state.handoffs.length;
  const badge = $("inbox-badge");
  badge.textContent = String(total);
  badge.classList.toggle("hidden", total === 0);
  const tb = $("tab-inbox-badge");
  tb.textContent = String(total);
  tb.classList.toggle("hidden", total === 0);
}

// Room member roles for pending set_role approvals, so the "previous role" is the room role, not the bot's own.
async function prefetchRoleRooms() {
  const ids = [...new Set(state.approvals.filter((a) => a.tool_name === "set_role" && a.room_id).map((a) => a.room_id))];
  await Promise.all(ids.map(async (id) => {
    try { state.roomMembers.set(id, (await apiRequest(`/v1/rooms/${encodeURIComponent(id)}`)).members || []); } catch { /* keep the bot role as fallback */ }
  }));
}

async function refreshHandoffs() {
  try {
    const lists = await Promise.all(state.bots.map((b) => apiRequest(`/v1/bots/${encodeURIComponent(b.id)}/threads`).catch(() => ({ threads: [] }))));
    state.handoffs = lists.flatMap((r) => (r.threads || []).filter((t) => t.status === "handoff_required"));
    state.handoffCount = state.handoffs.length;
    paintInboxBadge();
    if (state.route.name === "inbox") renderInboxBody();
    if (state.route.name === "chief") renderAside();
  } catch { /* ignore */ }
}

async function refreshTasks() {
  const gid = state.selectedGroupId || "";
  const res = await apiRequest(`/v1/tasks${gid ? `?group=${encodeURIComponent(gid)}` : ""}`);
  state.tasks = res.tasks || [];
  if (state.route.name === "tasks") renderTasks();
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
    openSettings(next.arg);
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
  $("needs-strip").classList.toggle("hidden", r.name !== "chief" || !state.token);
  if (!soft) closeAsideSheet(false);
  scroll.className = "pane main-scroll";

  if (!state.token) {
    head.className = "main-head";
    head.replaceChildren(el("h1", { text: "Flora" }));
    scroll.replaceChildren(el("div", { className: "view narrow" }, [el("p", { className: "muted", text: "Connect to a daemon with a bearer token to get started. Open Settings or use the token field above." })]));
    $("aside").classList.add("hidden");
    $("needs-strip").classList.add("hidden");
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
  for (const a of document.querySelectorAll("[data-tab]")) {
    const key = a.dataset.tab;
    const current = !settingsOpen && (key === r || (key === "rooms" && r === "room"));
    if (current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  for (const a of document.querySelectorAll(".nav-room")) {
    const cur = !settingsOpen && r === "room" && a.dataset.roomId === state.route.arg;
    if (cur) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

// ---- phone app bar + slide-over drawer (the same #nav element, restyled by CSS at <=640px)
let drawerReturn = null;
const drawerOpen = () => document.body.classList.contains("nav-open");

function setDrawerInert(on) {
  for (const id of ["appbar", "main", "aside", "tabbar"]) { const n = $(id); if (n) n.inert = on; }
}

function openDrawer() {
  if (!isPhone() || drawerOpen()) return;
  drawerReturn = document.activeElement;
  const nav = $("nav");
  document.body.classList.add("nav-open");
  nav.setAttribute("role", "dialog");
  nav.setAttribute("aria-modal", "true");
  $("appbar-menu").setAttribute("aria-expanded", "true");
  setDrawerInert(true);
  const cur = nav.querySelector('[aria-current="page"]') || $("nav-close");
  cur.focus();
}

function closeDrawer(restore = true) {
  if (!drawerOpen()) return;
  const nav = $("nav");
  document.body.classList.remove("nav-open");
  nav.removeAttribute("role");
  nav.removeAttribute("aria-modal");
  $("appbar-menu").setAttribute("aria-expanded", "false");
  setDrawerInert(false);
  if (restore && drawerReturn && document.contains(drawerReturn)) drawerReturn.focus();
  drawerReturn = null;
}

// The app bar shows the current screen title; the (CSS-hidden on phones) h1 in #main-head is the source.
function syncAppbarTitle() {
  const t = $("appbar-title");
  if (!t) return;
  const h = $("main-head").querySelector("h1");
  t.textContent = h ? h.textContent : "Flora";
}

function setupChrome() {
  $("appbar-menu").addEventListener("click", () => (drawerOpen() ? closeDrawer() : openDrawer()));
  $("nav-close").addEventListener("click", () => closeDrawer());
  $("nav-scrim").addEventListener("click", () => closeDrawer());
  $("nav").addEventListener("click", (e) => {
    if (e.target.closest("a[href], #btn-new-room")) closeDrawer(false);
  });
  window.addEventListener("hashchange", () => { closeDrawer(false); closeAsideSheet(false); });
  new MutationObserver(syncAppbarTitle).observe($("main-head"), { childList: true, subtree: true, characterData: true });
  phoneMQ.addEventListener("change", () => {
    closeDrawer(false);
    if (parseHash().name === "settings") swallow(onRouteChange());
  });
  compactMQ.addEventListener("change", () => closeAsideSheet(false));
  syncAppbarTitle();
}

// ---- list -> detail on compact screens (inbox, bots, blackboard share the .inbox container)
function paneBar(label) {
  const b = el("button", { type: "button", className: "sel pane-back", attrs: { "aria-label": `Back to ${label}` } }, [icon("back", 18), label]);
  b.addEventListener("click", () => closeDetail(b.closest(".inbox")));
  return el("div", { className: "pane-bar" }, [b]);
}
function openDetail(container) {
  if (!container || !isCompact()) return;
  container.classList.add("show-detail");
  const pane = container.querySelector(".inbox-detail");
  if (pane) pane.scrollTop = 0;
  const b = container.querySelector(".pane-back");
  if (b) b.focus();
}
function closeDetail(container) {
  if (!container) return;
  const had = container.classList.contains("show-detail");
  container.classList.remove("show-detail");
  if (had) {
    const row = container.querySelector('.inbox-list [aria-current="true"]');
    if (row) row.focus();
  }
}

// ---- aside as a full-screen sheet on compact screens (room details)
let asideReturn = null;
function openAsideSheet() {
  const a = $("aside");
  if (!isCompact() || a.classList.contains("sheet-open")) return;
  asideReturn = document.activeElement;
  a.classList.add("sheet-open");
  a.setAttribute("role", "dialog");
  a.setAttribute("aria-modal", "true");
  const c = a.querySelector(".aside-close");
  if (c) c.focus();
}
function closeAsideSheet(restore = true) {
  const a = $("aside");
  if (!a.classList.contains("sheet-open")) return;
  a.classList.remove("sheet-open");
  a.removeAttribute("role");
  a.removeAttribute("aria-modal");
  if (restore && asideReturn && document.contains(asideReturn)) asideReturn.focus();
  asideReturn = null;
}

// Inline "new room" row in the nav. navNew = null | { where: "top" | "group", group: id | null, text, busy }.
let navNew = null;

function openNavNewRoom(groupId, where = "group", bots = null, text = null) {
  navNew = { where, group: groupId || null, text: text != null ? text : navNew ? navNew.text : "", busy: false, bots: bots || null };
  renderNavRooms();
  const inp = document.querySelector(".nav-new-room input");
  if (inp) inp.focus();
}

function closeNavNewRoom() {
  navNew = null;
  renderNavRooms();
}

async function createNavRoom() {
  if (!navNew || navNew.busy) return;
  const name = navNew.text.trim();
  if (!name) return;
  const groupId = navNew.where === "top" ? state.selectedGroupId || null : navNew.group;
  navNew.busy = true;
  try {
    const res = await apiRequest("/v1/rooms", { method: "POST", body: { name, group_id: groupId } });
    const room = res.room || {};
    const bots = navNew.bots || [];
    navNew = null;
    const failed = [];
    for (const id of bots) {
      try { await apiRequest(`/v1/rooms/${encodeURIComponent(room.id)}/members`, { method: "POST", body: { bot: id } }); }
      catch (err) { const b = getBotById(id); failed.push(`@${b ? b.name : id}: ${err.message}`); }
    }
    await refreshGroupsAndRooms();
    const who = bots.map((id) => { const b = getBotById(id); return `@${b ? b.name : id}`; }).join(" and ");
    if (failed.length) showToast(`Created #${room.name || name}; could not add ${failed.join("; ")}`, "warn");
    else showToast(bots.length ? `Created #${room.name || name} with ${who}` : `Created room #${room.name || name}`);
    if (room.id) window.location.hash = `#/room/${encodeURIComponent(room.id)}`;
    if (state.route.name === "rooms") await renderRoute(true);
  } catch (err) {
    if (navNew) navNew.busy = false;
    showToast(err.message, "error");
    const inp = document.querySelector(".nav-new-room input");
    if (inp) inp.focus();
  }
}

function buildNavNewRow() {
  const groupId = navNew.where === "top" ? state.selectedGroupId || null : navNew.group;
  const g = groupId ? getGroupById(groupId) : null;
  const input = el("input", { type: "text", className: "nav-new-input", attrs: { placeholder: "Room name", "aria-label": "New room name", autocomplete: "off", maxlength: 80 } });
  input.value = navNew.text;
  input.addEventListener("input", () => { if (navNew) navNew.text = input.value; });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); swallow(createNavRoom()); }
    else if (e.key === "Escape") { e.preventDefault(); closeNavNewRoom(); }
  });
  input.addEventListener("blur", () => {
    setTimeout(() => { if (navNew && !navNew.busy && !navNew.text.trim() && document.activeElement !== input) closeNavNewRoom(); }, 0);
  });
  const more = el("button", { type: "button", className: "nav-new-more", text: "More options…" });
  more.addEventListener("mousedown", (e) => e.preventDefault());
  more.addEventListener("click", () => {
    if (!state.token) return;
    if (groupId) state.selectedGroupId = groupId;
    closeNavNewRoom();
    openNewRoomDialog("blank");
  });
  const pair = (navNew.bots || []).map((id) => getBotById(id)).filter(Boolean);
  return el("div", { className: "nav-new-room" }, [
    input,
    pair.length ? el("div", { className: "nav-new-bots" }, [el("span", { className: "faint", text: "with" }), ...pair.map((b) => el("span", { className: "nav-new-chip" }, [el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: botInitial(b.name) }), el("span", { text: `@${b.name}` })]))]) : null,
    el("div", { className: "nav-new-foot" }, [el("span", { className: "nav-new-target", text: g ? `in ${g.name}` : "ungrouped" }), more]),
  ]);
}

// ---- bots in the nav + drag a bot onto a room
const BOT_DND = "application/x-flora-bot";

function renderNavBots() {
  const host = $("nav-bot-list");
  if (!host) return;
  clearEl(host);
  for (const b of state.bots) {
    const row = el("a", { className: "sel nav-bot", title: "Drag into a room to add, or onto another bot to start a room with both", attrs: { href: `#/bots/${encodeURIComponent(b.id)}`, draggable: "true", "data-bot-id": b.id } }, [
      el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: botInitial(b.name) }),
      el("span", { className: "nav-bot-name", text: `@${b.name}` }),
      b.role ? el("span", { className: "meta", text: b.role }) : null,
    ]);
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData(BOT_DND, b.id);
      e.dataTransfer.setData("text/plain", `@${b.name}`);
      document.body.classList.add("dragging-bot");
      row.classList.add("drag-src");
    });
    row.addEventListener("dragend", () => row.classList.remove("drag-src"));
    wireBotOnBotDrop(row, b);
    host.appendChild(row);
  }
  if (!state.bots.length) host.appendChild(el("div", { className: "nav-empty", text: "No bots yet" }));
}

function clearBotDropHighlights() {
  document.body.classList.remove("dragging-bot");
  for (const n of document.querySelectorAll(".drop-over")) n.classList.remove("drop-over");
}
document.addEventListener("dragend", clearBotDropHighlights);
document.addEventListener("drop", () => setTimeout(clearBotDropHighlights, 0));

function wireBotDrop(node, getRoomId) {
  const isBot = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes(BOT_DND);
  node.addEventListener("dragover", (e) => {
    if (!isBot(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    node.classList.add("drop-over");
  });
  node.addEventListener("dragleave", (e) => {
    if (!isBot(e)) return;
    if (e.relatedTarget && node.contains(e.relatedTarget)) return;
    node.classList.remove("drop-over");
  });
  node.addEventListener("drop", (e) => {
    if (!isBot(e)) return;
    e.preventDefault();
    e.stopPropagation();
    node.classList.remove("drop-over");
    clearBotDropHighlights();
    const botId = e.dataTransfer.getData(BOT_DND);
    if (botId) swallow(addBotToRoom(botId, getRoomId()));
  });
}

// Drop a bot onto another bot: open the inline new-room row prefilled with both bots.
// Enter creates the room (POST /v1/rooms) and adds both with their own roles (POST /v1/rooms/:id/members).
function wireBotOnBotDrop(row, target) {
  const isBot = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes(BOT_DND);
  row.addEventListener("dragover", (e) => {
    if (!isBot(e) || row.classList.contains("drag-src")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    row.classList.add("drop-over");
  });
  row.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && row.contains(e.relatedTarget)) return;
    row.classList.remove("drop-over");
  });
  row.addEventListener("drop", (e) => {
    if (!isBot(e)) return;
    e.preventDefault();
    e.stopPropagation();
    clearBotDropHighlights();
    const srcId = e.dataTransfer.getData(BOT_DND);
    const src = getBotById(srcId);
    if (!src || src.id === target.id) return;
    openNavNewRoom(state.selectedGroupId || null, "top", [target.id, src.id], `${target.name}-${src.name}`);
    const inp = document.querySelector(".nav-new-room input");
    if (inp) inp.select();
  });
}

async function addBotToRoom(botId, roomId) {
  const bot = getBotById(botId);
  const c = state.chat && state.chat.kind === "room" && state.chat.roomId === roomId ? state.chat : null;
  const room = (state.rooms.find((r) => r.id === roomId)) || (c && c.detail && c.detail.room) || { name: roomId };
  const label = `@${bot ? bot.name : botId}`;
  try {
    let members = c && c.detail ? c.detail.members : state.roomMembers.get(roomId);
    if (!members) members = (await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}`)).members || [];
    if (members.some((m) => m.bot_id === botId)) {
      state.roomMembers.set(roomId, members);
      showToast(`${label} is already in #${room.name}`);
      return;
    }
    await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}/members`, { method: "POST", body: { bot: botId } });
    if (c) { await reloadRoomDetail(c); state.roomMembers.set(roomId, c.detail.members || []); }
    else state.roomMembers.set(roomId, (await apiRequest(`/v1/rooms/${encodeURIComponent(roomId)}`)).members || []);
    showToast(`Added ${label} to #${room.name}`);
    if (state.route.name === "rooms") await renderRoute(true);
  } catch (err) { showToast(err.message, "error"); }
}

function renderNavRooms() {
  const tree = $("nav-room-tree");
  const refocus = !!(navNew && tree.contains(document.activeElement) && document.activeElement.closest(".nav-new-room"));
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
  const roomLink = (r) => {
    const a = el("a", { className: "sel nav-room", attrs: { href: `#/room/${encodeURIComponent(r.id)}`, "data-room-id": r.id } }, [
      el("span", { className: "hash", text: "#" }),
      el("span", { text: r.name }),
      r.paused ? el("span", { className: "meta", text: "paused" }) : null,
    ]);
    wireBotDrop(a, () => r.id);
    return a;
  };
  const chev = () => icon("chevron", 12).cloneNode(true);
  const mkGroup = (key, label, rooms) => {
    const det = el("details", { attrs: { "data-group": key, open: openState.has(key) ? (openState.get(key) ? true : null) : true }, className: "nav-group" });
    const plus = el("button", { type: "button", className: "nav-group-add", title: `New room in ${label}`, attrs: { "aria-label": `New room in ${label}` } }, [icon("plus", 12).cloneNode(true)]);
    plus.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      det.open = true;
      openNavNewRoom(key === "_ungrouped" ? null : key);
    });
    const sum = el("summary", {}, [chev(), el("span", { text: label }), plus, el("span", { className: "count", text: String(rooms.length) })]);
    sum.querySelector("svg").classList.add("chev");
    det.appendChild(sum);
    const body = el("div", { className: "nav-group-body" }, rooms.map(roomLink));
    if (navNew && navNew.where === "group" && (navNew.group || "_ungrouped") === key) body.prepend(buildNavNewRow());
    det.appendChild(body);
    return det;
  };
  if (navNew && navNew.where === "top") tree.appendChild(buildNavNewRow());
  const hadGroupForNew = navNew && navNew.where === "group" && (navNew.group ? state.groups.some((g) => g.id === navNew.group) : ungrouped.length > 0);
  if (navNew && navNew.where === "group" && !hadGroupForNew) { navNew.where = "top"; tree.appendChild(buildNavNewRow()); }
  if (state.groups.length === 0 && ungrouped.length === 0) {
    if (!navNew) tree.appendChild(el("div", { className: "nav-empty", text: "No rooms yet" }));
  } else {
    for (const g of state.groups) tree.appendChild(mkGroup(g.id, g.name, byGroup.get(g.id) || []));
    if (ungrouped.length) tree.appendChild(mkGroup("_ungrouped", "Ungrouped", ungrouped));
  }
  if (refocus) { const inp = tree.querySelector(".nav-new-room input"); if (inp) inp.focus(); }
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
      el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: botInitial(name) }),
      el("span", { className: "name", text: `@${name}` }),
      el("span", { className: "meta", text: [(opts.roleFor && m.sender_bot_id && opts.roleFor(m.sender_bot_id)) || (bot ? bot.role : ""), m.model_used || ""].filter(Boolean).join(" · ") }),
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
      el("span", {}, ["Handoff from ", el("b", { text: from ? `#${from.name}` : "another room" }), " via ", el("span", { className: "mono", text: "send_to_room" })]),
      el("span", { className: "time", text: fmtTime(m.created_at) }),
    ]),
    bot ? el("div", { className: "line" }, [el("b", { text: `@${bot.name}` }), " ", el("span", { className: "meta mono", text: `${bot.engine || "native"} · ${bot.model || ""}` })]) : null,
    el("div", { className: "muted" }, [renderMarkdown(m.content || "")]),
  ]);
}

// Outgoing half of send_to_room, stored in the source room as "[Cross-room -> #target] text".
function handoffToNode(m) {
  const mt = /^\[Cross-room -> #([^\]]+)\]\s*/.exec(m.content || "");
  const body = mt ? (m.content || "").slice(mt[0].length) : (m.content || "");
  const bot = m.sender_bot_id ? getBotById(m.sender_bot_id) : null;
  return el("div", { className: "handoff-from" }, [
    el("div", { className: "top" }, [
      icon("arrow", 14),
      el("span", {}, ["Handoff to ", el("b", { text: mt ? `#${mt[1]}` : "another room" }), " via ", el("span", { className: "mono", text: "send_to_room" })]),
      el("span", { className: "time", text: fmtTime(m.created_at) }),
    ]),
    bot ? el("div", { className: "line" }, [el("b", { text: `@${bot.name}` })]) : null,
    el("div", { className: "muted" }, [renderMarkdown(body)]),
  ]);
}

const isQuietAck = (text) => ["NO_REPLY", "ACK_SILENT"].includes(String(text || "").trim().toUpperCase());

function quietLine(m) {
  const bot = m.sender_bot_id ? getBotById(m.sender_bot_id) : null;
  return el("div", { className: "event-line", attrs: { role: "status" } }, [
    el("span", { className: "rule", attrs: { "aria-hidden": "true" } }),
    el("span", { className: "ev", text: `${bot ? `@${bot.name}` : "bot"} · ${String(m.content).trim().toUpperCase()}` }),
    el("span", { text: fmtTime(m.created_at) }),
    el("span", { className: "rule", attrs: { "aria-hidden": "true" } }),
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
  const extras = (opts.extras || []).slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  let ex = 0;
  for (const m of messages) {
    if (m.role === "tool") continue;
    while (ex < extras.length && String(extras[ex].at) <= String(m.created_at)) { flush(); nodes.push(extras[ex].node); ex += 1; }
    if (m.sender_type === "cross_room_out") { flush(); nodes.push(handoffToNode(m)); continue; }
    if (m.from_room_id) { flush(); nodes.push(handoffFromNode(m)); continue; }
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
    if (m.sender_type === "bot" && isQuietAck(m.content)) { flush(); nodes.push(quietLine(m)); continue; }
    if ((m.content && m.content.trim()) || m.reasoning_content) {
      flush();
      nodes.push(assistantNode(m, opts));
    }
    for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) batch.push(toolEntryFromCall(tc, results.get(tc.id)));
  }
  flush();
  while (ex < extras.length) { nodes.push(extras[ex].node); ex += 1; }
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

// Text for a bot_role_updated payload: the new role plus toolset/model when the event carries them.
function roleChangeText(p) {
  const extra = [p.toolset ? `toolset ${p.toolset}` : "", p.model ? `model ${p.model}` : ""].filter(Boolean).join(", ");
  return `${p.role || "updated"}${extra ? ` (${extra})` : ""}`;
}

function roomMemberRole(c, botId) {
  const m = c && c.detail && (c.detail.members || []).find((x) => x.bot_id === botId);
  return m ? m.role : null;
}

// Legacy pending set_role approvals carry {role, scope, sync_toolset, reason}. New set_role calls never need approval.
function roleChangeInfo(a) {
  const args = parseJsonSafe(a.args || a.args_json);
  if (a.tool_name !== "set_role" || !args || typeof args !== "object" || !args.role) return null;
  const bot = a.bot_id ? getBotById(a.bot_id) : null;
  const room = a.room_id ? getRoomById(a.room_id) : null;
  const role = String(args.role).trim();
  const scope = String(args.scope || (a.room_id ? "room" : "bot")).toLowerCase();
  let prev = bot ? bot.role : "";
  const c = state.chat;
  if (scope === "room") {
    const live = c && c.kind === "room" && c.roomId === a.room_id ? roomMemberRole(c, a.bot_id) : null;
    const cached = (state.roomMembers.get(a.room_id) || []).find((m) => m.bot_id === a.bot_id);
    prev = live || (cached && cached.role) || prev;
  }
  const toolset = typeof args.toolset === "string" && args.toolset ? args.toolset : null;
  return { role, scope, prev, toolset, room, reason: typeof args.reason === "string" ? args.reason.trim() : "" };
}

function approvalCardNode(a) {
  const botName = botLabel(a.bot_id);
  const rc = roleChangeInfo(a);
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
    rc
      ? el("div", { className: "line" }, [el("b", { text: botName }), ` wants to change its role${rc.scope === "room" && rc.room ? ` in #${rc.room.name}` : ""}: ${rc.prev || "?"} → ${rc.role}${rc.toolset ? ` (toolset ${rc.toolset})` : ""}`])
      : el("div", { className: "line" }, [el("b", { text: botName }), ` ${a.action_summary ? `wants to: ${a.action_summary}` : `wants to use ${a.tool_name}`}`]),
    rc ? el("div", { className: "result" }, [`${rc.reason ? `Reason: ${rc.reason}. ` : ""}${rc.scope === "room" ? "Room scope only; the bot's own role is unchanged." : "Applies to the bot everywhere."} No undo: set the role again to revert.`]) : el("code", { className: "cmd", text: approvalCommand(a) }),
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
  const opts = { showSender: c.kind === "room", roleFor: c.kind === "room" ? (id) => roomMemberRole(c, id) : null, extras: c.kind === "room" ? c.auditExtras || [] : [] };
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
      opts.sub ? el("div", { className: `sub${opts.subDesktopOnly ? " desktop-only" : ""}`, text: opts.sub }) : null,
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
  if (!isPhone()) composer.textarea.focus();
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
    const who = data.name || (data.bot_id && (getBotById(data.bot_id) || {}).name) || "bot";
    c.events.push({ name: "bot_role_updated", text: `@${who} is now ${roleChangeText(data)}${room ? ` in #${room.name}` : ""}` });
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
// Compact screens replace the aside with a one-line "Needs you" strip above the transcript.
function paintNeedsStrip() {
  const strip = $("needs-strip");
  if (!strip) return;
  const n = state.approvals.length, d = state.drafts.length, h = state.handoffCount;
  const plural = (c, w) => `${c} ${w}${c === 1 ? "" : "s"}`;
  const any = n + d + h > 0;
  strip.replaceChildren(
    el("span", { className: `dot${any ? " warn" : ""}`, attrs: { "aria-hidden": "true" } }),
    el("span", { className: "strip-k", text: "Needs you" }),
    el("span", { className: "strip-v", text: any ? `${plural(n, "approval")} · ${plural(d, "draft")} · ${plural(h, "handoff")}` : "Nothing waiting" }),
    icon("forward", 16),
  );
  strip.setAttribute("aria-label", any ? `Needs you: ${plural(n, "approval")}, ${plural(d, "draft")}, ${plural(h, "handoff")}. Open inbox` : "Nothing needs you. Open inbox");
}

function renderAside() {
  const aside = $("aside");
  if (state.route.name !== "chief") return;
  aside.setAttribute("aria-label", "Today");
  paintNeedsStrip();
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
  const detailsBtn = el("button", { type: "button", className: "sel btn only-compact", attrs: { "aria-haspopup": "dialog" } }, [icon("panel", 14), "Details"]);
  detailsBtn.addEventListener("click", () => openAsideSheet());
  setHead(`#${room.name}`, { ruled: true, prefix: grp ? `${grp.name}/` : "", sub: room.purpose || "", actions: [el("span", { className: "tag", title: "Maximum bot-to-bot hops per message", text: `max_hops ${room.max_hops}` }), pauseBtn, detailsBtn] });
  const slot = document.getElementById("room-paused-note");
  if (slot) slot.remove();
  if (room.paused) {
    const note = el("div", { id: "room-paused-note", className: "card paused-note", attrs: { role: "status" } }, [
      el("div", { className: "card-head" }, [el("span", { className: "dot warn", attrs: { "aria-hidden": "true" } }), el("span", { className: "muted", text: "Room paused. Bots will not take new turns until you resume." })]),
    ]);
    $("main-head").after(note);
  }
  renderRoomAside();
}

function memberEngine(bot) {
  return bot ? [bot.engine || "native", bot.model].filter(Boolean).join(" · ") : "";
}

function renderRoomAside() {
  const c = state.chat;
  const aside = $("aside");
  if (!c || c.kind !== "room" || !c.detail) return;
  aside.setAttribute("aria-label", "Room details");
  const room = c.detail.room;
  const members = c.detail.members || [];
  const x = c.extra || { loaded: false, tasks: [], docs: [], spend: null };
  const inRoom = new Set(members.map((m) => m.bot_id));
  const candidates = state.bots.filter((b) => !inRoom.has(b.id));
  const sel = el("select", { className: "sel-input", attrs: { "aria-label": "Add member" } }, candidates.map((b) => el("option", { value: b.id, text: `@${b.name} (${roleText(b.role)})` })));
  const add = el("button", { type: "button", className: "btn btn-sm", text: "Add" });
  add.addEventListener("click", async () => {
    if (!sel.value) return;
    try {
      await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/members`, { method: "POST", body: { bot: sel.value } });
      await reloadRoomDetail(c);
      showToast("Member added");
    } catch (err) { showToast(err.message, "error"); }
  });
  const memberRow = (m) => {
    const bot = getBotById(m.bot_id);
    const isLead = room.lead_bot_id === m.bot_id;
    const override = bot && m.role && m.role !== bot.role && !(isLead && m.role === "lead");
    return el("div", { className: "member-row" }, [
      el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: botInitial(bot ? bot.name : "?") }),
      el("div", { className: "who" }, [
        el("span", {}, [el("span", { className: "n", text: `@${bot ? bot.name : m.bot_id}` }), " ", el("span", { className: "role", text: roleText(m.role) }), isLead ? el("span", { className: "faint-tag", text: "lead" }) : null, override ? el("span", { className: "faint-tag", title: `The bot's own role is ${roleText(bot.role)}`, text: "room override" }) : null]),
        bot ? el("span", { className: "eng", text: memberEngine(bot) }) : null,
      ]),
    ]);
  };
  const membersSec = el("section", { className: "members-drop" }, [
    el("h2", { text: "Members" }),
    ...members.map(memberRow),
    members.length === 0 ? el("div", { className: "empty", text: "No members yet." }) : null,
    candidates.length ? el("div", { className: "toolbar" }, [sel, add]) : null,
  ]);
  wireBotDrop(membersSec, () => c.roomId);
  const closeBtn = el("button", { type: "button", className: "sel btn aside-close" }, [icon("back", 16), "Back to room"]);
  closeBtn.addEventListener("click", () => closeAsideSheet());
  const secs = [
    closeBtn,
    membersSec,
  ];

  // Current in-progress task(s) for this room.
  const live = x.tasks.filter((t) => t.status === "in_progress");
  const taskSec = el("section", {}, [el("h2", { text: "Task" })]);
  if (!x.loaded) taskSec.appendChild(el("div", { className: "empty", text: "Loading…" }));
  else if (!live.length) taskSec.appendChild(el("div", { className: "empty", text: room.group_id ? "No task in progress in this room." : "Tasks belong to a group." }));
  for (const t of live.slice(0, 2)) {
    const unblocks = x.allTasks.filter((o) => Array.isArray(o.depends_on) && o.depends_on.includes(t.id)).length;
    taskSec.appendChild(el("a", { className: "aside-card", attrs: { href: "#/tasks" }, onClick: () => { state.selectedGroupId = room.group_id; } }, [
      el("div", { className: "row" }, [el("span", { className: "mono small", text: shortId(t.id) }), el("span", { className: "status-pill" }, [el("span", { className: "dot ok", attrs: { "aria-hidden": "true" } }), t.status])]),
      el("div", { text: t.title }),
      t.git_branch || t.worktree_path ? el("div", { className: "mono small muted" }, [t.git_branch ? el("div", { text: t.git_branch }) : null, t.worktree_path ? el("div", { className: "brk", text: t.worktree_path }) : null]) : null,
      unblocks ? el("div", { className: "small muted", text: `Unblocks ${unblocks} task${unblocks === 1 ? "" : "s"}` }) : null,
    ]));
  }
  if (live.length > 2) taskSec.appendChild(el("div", { className: "small faint", text: `+${live.length - 2} more in progress` }));
  secs.push(taskSec);

  if (room.group_id) {
    const grp = getGroupById(room.group_id);
    const bb = el("section", {}, [el("h2", { text: "Group blackboard" })]);
    if (!x.loaded) bb.appendChild(el("div", { className: "empty", text: "Loading…" }));
    else if (!x.docs.length) bb.appendChild(el("div", { className: "empty", text: "No documents yet." }));
    for (const d of x.docs) {
      bb.appendChild(el("a", { className: "bb-row", attrs: { href: "#/blackboard" }, onClick: () => { state.selectedGroupId = room.group_id; state.selectedBbDoc = d.name; } }, [
        el("span", { className: "mono", text: d.name }),
        el("span", { className: "small muted" }, [d.locked ? "locked · " : "", `v${d.version || 1}`]),
      ]));
    }
    if (grp) bb.appendChild(el("div", { className: "small faint", text: `Shared by every room in ${grp.name}.` }));
    secs.push(bb);
  }

  const budget = el("section", {}, [el("h2", { text: "Room budget" })]);
  if (typeof room.budget_usd_limit === "number") {
    budget.appendChild(el("div", { className: "spend" }, [el("span", { className: "amt", text: fmtUsd(room.budget_usd_limit) }), el("span", { className: "of", text: "budget_usd_limit" })]));
  } else {
    budget.appendChild(el("div", { className: "note", text: "No budget limit set for this room." }));
  }
  budget.appendChild(el("div", { className: "small faint", text: "Per-room spend is not exposed by the API." }));
  if (x.spend != null) {
    budget.appendChild(el("div", { className: "row small" }, [el("span", { className: "muted", title: "Sum of /v1/stats?bot_id=… over this room's members, across every room they work in", text: "Members' spend, all rooms" }), el("span", { className: "mono", text: fmtUsd(x.spend) })]));
  }
  secs.push(budget);
  aside.replaceChildren(...secs);
}

function shortId(id) {
  const t = String(id || "");
  return t.length > 12 ? t.slice(-8) : t;
}

async function loadRoomExtras(c) {
  if (!c || c.kind !== "room" || !c.detail) return;
  const room = c.detail.room;
  const gid = room.group_id;
  const members = c.detail.members || [];
  const [tasksRes, docsRes, stats] = await Promise.all([
    gid ? apiRequest(`/v1/tasks?group=${encodeURIComponent(gid)}`).catch(() => ({ tasks: [] })) : { tasks: [] },
    gid ? apiRequest(`/v1/groups/${encodeURIComponent(gid)}/blackboard`).catch(() => ({ docs: [] })) : { docs: [] },
    Promise.all(members.map((m) => apiRequest(`/v1/stats?bot_id=${encodeURIComponent(m.bot_id)}`).catch(() => null))),
  ]);
  if (state.chat !== c) return;
  const allTasks = tasksRes.tasks || [];
  const got = stats.filter(Boolean);
  c.extra = {
    loaded: true,
    allTasks,
    tasks: allTasks.filter((t) => t.room_id === room.id),
    docs: docsRes.docs || [],
    spend: got.length ? got.reduce((n, r) => n + Number(r.estimated_usd || 0), 0) : null,
  };
  renderRoomAside();
}

// Persisted bot_role_updated audit rows for this room, interleaved into the transcript by time.
async function loadRoomAudit(c) {
  try {
    const res = await apiRequest("/v1/audit?limit=200");
    if (state.chat !== c) return;
    c.auditExtras = (res.entries || [])
      .filter((r) => r.event_type === "bot_role_updated" && r.room_id === c.roomId)
      .map((r) => {
        const d = r.detail || {};
        const b = getBotById(d.bot_id || r.bot_id);
        return { at: r.created_at, node: eventLine("bot_role_updated", `@${b ? b.name : "bot"} is now ${roleChangeText(d)} in #${c.roomName}`) };
      });
    renderTranscript();
  } catch { /* audit is optional context */ }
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
  swallow(loadRoomExtras(c));
  swallow(loadRoomAudit(c));
  connectRoomStream(c);
  if (!isPhone()) composer.textarea.focus();
}

// `/role <bot> <role text...>` calls POST /v1/rooms/:id/members, the same call the CLI REPL makes
// (a room-scoped role text; the bot's own role is unchanged). Human action, no approval.
async function roomRoleCommand(c, text) {
  const m = /^\/role\s+@?(\S+)\s+([\s\S]+)$/.exec(text.trim());
  const usage = "usage: /role <bot> <role text> (free text, e.g. /role @alice invoice pagination researcher)";
  const fail = (detail) => { c.errors.push({ title: "/role", detail }); renderTranscript(); };
  if (!m) return fail(usage);
  const name = m[1];
  const role = m[2].trim();
  const bot = getBotByName(name);
  const member = bot && (c.detail.members || []).find((x) => x.bot_id === bot.id);
  if (!bot || !member) return fail(`@${name} is not a member of #${c.roomName}. Add it from the Members panel first.`);
  if (role.length > 200 || /[\r\n]/.test(role)) return fail("A role is one line of at most 200 characters.");
  if (role.toLowerCase() === "coordinator") return fail("The coordinator role is reserved for the chief bot.");
  if (member.role === role) return fail(`@${bot.name} already has that role in #${c.roomName}.`);
  try {
    await apiRequest(`/v1/rooms/${encodeURIComponent(c.roomId)}/members`, { method: "POST", body: { bot: bot.id, role } });
    await reloadRoomDetail(c);
    c.events.push({ name: "bot_role_updated", text: `@${bot.name} is now ${role} in #${c.roomName} · set by you` });
    renderTranscript();
  } catch (err) { fail(err.message); }
}

async function sendRoomMessage(content) {
  const c = state.chat;
  if (!c || c.kind !== "room") return;
  c.errors = [];
  if (/^\/role(\s|$)/.test(content)) { await roomRoleCommand(c, content); return; }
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
          swallow(Promise.all([reloadRoomDetail(c), loadRoomAudit(c)]));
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
const inboxUi = { tab: "all", selected: null, editing: null, notes: new Map() };
const INBOX_TABS = [["all", "All"], ["approvals", "Approvals"], ["drafts", "Drafts"], ["handoffs", "Handoffs"], ["audit", "Audit"]];

function fmtAgo(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return d.toLocaleDateString();
}

function fmtFull(iso) {
  const d = new Date(iso);
  return !iso || Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });
}

function roomLabel(roomId) {
  const room = roomId ? getRoomById(roomId) : null;
  if (!room) return "";
  const grp = room.group_id ? getGroupById(room.group_id) : null;
  return grp ? `${grp.name}/#${room.name}` : `#${room.name}`;
}

const itemSource = (roomId, botId) => [roomLabel(roomId), botId ? botLabel(botId) : ""].filter(Boolean).join(" · ") || "workspace";
const article = (word) => (/^[aeiou]/i.test(word) ? "an" : "a");

function approvalTitle(a, short) {
  const who = botLabel(a.bot_id);
  const rc = roleChangeInfo(a);
  if (rc) return short ? `set_role: ${who} to ${rc.role}` : `${who} wants to become ${article(rc.role)} ${rc.role}`;
  const what = a.action_summary || `use ${a.tool_name}`;
  return short ? truncate(a.action_summary || a.tool_name, 70) : `${who} wants to ${what}`;
}

function inboxItems() {
  const items = [];
  for (const a of state.approvals) items.push({ key: `approval:${a.id}`, type: "approval", kind: "Approval", title: approvalTitle(a, true), source: itemSource(a.room_id, a.bot_id), at: a.created_at, ref: a });
  for (const d of state.drafts) items.push({ key: `draft:${d.id}`, type: "draft", kind: `Draft · ${d.kind}`, title: d.title || d.kind, source: itemSource(d.room_id, d.bot_id), at: d.created_at, ref: d });
  for (const t of state.handoffs) items.push({ key: `handoff:${t.id}`, type: "handoff", kind: "Handoff", title: `${botLabel(t.bot_id)} paused${t.handoff_note ? `: ${truncate(t.handoff_note, 48)}` : ""}`, source: itemSource(t.room_id, t.bot_id), at: t.updated_at, ref: t });
  items.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  return items;
}

function auditItems() {
  return state.auditLog.map((r) => ({ key: `audit:${r.id}`, type: "audit", kind: r.event_type, title: r.event_type, source: r.actor, at: r.created_at, ref: r }));
}

async function viewInbox() {
  setHead("Inbox", { ruled: true, subDesktopOnly: true, sub: "Drafts, approvals and handoffs waiting on you, plus the audit log", actions: [btn("Refresh", "sel btn-quiet", () => swallow(Promise.all([refreshInbox(), refreshHandoffs()])))] });
  const scroll = $("main-scroll");
  scroll.className = "pane main-scroll flush";
  scroll.replaceChildren(el("div", { className: "inbox", id: "inbox-body" }));
  await Promise.all([refreshInbox(), refreshHandoffs()]);
  renderInboxBody();
}

function renderInboxBody() {
  const v = document.getElementById("inbox-body");
  if (!v) return;
  const all = inboxItems();
  const isAudit = inboxUi.tab === "audit";
  const visible = isAudit ? auditItems() : all.filter((i) => inboxUi.tab === "all" || `${i.type}s` === inboxUi.tab);
  const sel = visible.find((i) => i.key === inboxUi.selected) || visible[0] || null;
  const selKey = sel ? sel.key : null;
  const prevList = v.querySelector(".inbox-rows");
  const prevScroll = prevList ? prevList.scrollTop : 0;
  const prevKey = v.dataset.sel || null;
  inboxUi.selected = selKey;
  if (inboxUi.editing && (!sel || sel.type !== "draft" || sel.ref.id !== inboxUi.editing.id)) inboxUi.editing = null;

  const tabs = el("div", { className: "inbox-tabs", attrs: { role: "group", "aria-label": "Filter" } }, INBOX_TABS.map(([key, label]) => {
    const n = key === "audit" ? "" : ` ${all.filter((i) => key === "all" || `${i.type}s` === key).length}`;
    return el("button", { type: "button", className: "sel tab", text: `${label}${n}`, attrs: { "aria-pressed": inboxUi.tab === key ? "true" : "false" }, onClick: () => { inboxUi.tab = key; inboxUi.selected = null; renderInboxBody(); } });
  }));
  const rows = el("ul", { className: "inbox-rows pane" }, visible.map((i) => el("li", {}, [
    el("button", { type: "button", className: "sel inbox-row", attrs: { "aria-current": i.key === selKey ? "true" : "false" }, onClick: () => { inboxUi.selected = i.key; renderInboxBody(); openDetail(v); } }, [
      el("span", { className: "r1" }, [el("span", { className: `kind${i.type === "audit" ? " mono" : i.type === "draft" ? "" : " warn"}`, text: i.kind }), el("span", { className: "faint", text: fmtAgo(i.at) })]),
      i.type === "audit" ? null : el("span", { className: "t", text: i.title }),
      el("span", { className: "src mono", text: i.source }),
    ]),
  ])));
  const listEmpty = visible.length === 0
    ? el("div", { className: "inbox-empty", text: isAudit ? "No audit entries recorded." : all.length === 0 ? "All caught up." : "Nothing in this tab." })
    : null;
  const list = el("section", { className: "inbox-list", attrs: { "aria-label": "Inbox items" } }, [tabs, rows, listEmpty]);

  const detail = el("section", { className: "inbox-detail pane", id: "inbox-detail", attrs: { "aria-label": "Detail" } });
  // Keep an in-progress text field alive when only the list changed underneath it.
  const old = document.getElementById("inbox-detail");
  const typing = old && old.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  // The item that was open is gone (approved, discarded, resumed): fall back to the list on compact screens.
  if (prevKey && prevKey !== selKey && v.classList.contains("show-detail")) v.classList.remove("show-detail");
  const bar = paneBar("Inbox");
  if (typing && prevKey === selKey && selKey) {
    v.replaceChildren(bar, list, old);
  } else {
    if (!sel) {
      detail.appendChild(isAudit || all.length ? el("div", { className: "inbox-clear" }, [el("div", { className: "muted", text: isAudit ? "No audit entries yet." : "Pick an item to review it." })])
        : el("div", { className: "inbox-clear" }, [icon("arrow", 28), el("div", { className: "strong", text: "Nothing needs you right now." }), el("div", { className: "muted", text: "Bots will show up here when they need a decision." })]));
    } else {
      detail.appendChild(inboxDetailNode(sel));
    }
    v.replaceChildren(bar, list, detail);
  }
  v.dataset.sel = selKey || "";
  const newRows = v.querySelector(".inbox-rows");
  if (newRows) newRows.scrollTop = prevScroll;
}

function ibKicker(text, warn) {
  return el("div", { className: `ib-kicker${warn ? " warn" : ""}` }, [warn ? el("span", { className: "dot", attrs: { "aria-hidden": "true" } }) : null, text]);
}
function ibBlock(label, ...kids) {
  return el("div", { className: "ib-block" }, [el("div", { className: "ib-label", text: label }), el("div", { className: "ib-text" }, kids.flat())]);
}
const ibCode = (t) => el("code", { className: "inline", text: t });
function ibGrid(pairs) {
  return el("div", { className: "ib-grid" }, pairs.filter((p) => p[1]).map(([k, val]) => el("div", { className: "ib-cell" }, [el("div", { className: "ib-label", text: k }), el("div", { className: "mono small", text: val })])));
}

function inboxDetailNode(item) {
  const wrap = el("div", { className: "ib-inner" });
  if (item.type === "approval") wrap.append(...approvalDetailNodes(item.ref));
  else if (item.type === "draft") wrap.append(...draftDetailNodes(item.ref));
  else if (item.type === "handoff") wrap.append(...handoffDetailNodes(item.ref));
  else wrap.append(...auditDetailNodes(item.ref));
  return wrap;
}

function approvalDetailNodes(a) {
  const who = botLabel(a.bot_id);
  const rc = roleChangeInfo(a);
  const args = parseJsonSafe(a.args || a.args_json);
  const hasArgs = args && typeof args === "object" && Object.keys(args).length > 0;
  const bot = a.bot_id ? getBotById(a.bot_id) : null;
  const out = [ibKicker(`Approval · ${approvalContext(a)}`, true), el("h2", { className: "ib-title", text: approvalTitle(a, false) })];
  out.push(el("code", { className: "ib-cmd", text: rc ? `set_role ${JSON.stringify(args)}` : approvalCommand(a) }));
  if (!rc && hasArgs && !(Object.keys(args).length === 1 && typeof args.command === "string")) out.push(ibBlock("Arguments", el("pre", { className: "block", text: JSON.stringify(args, null, 2) })));
  if (rc && rc.reason) out.push(ibBlock("Reason given", rc.reason));
  if (rc) {
    const where = rc.scope === "room" && rc.room ? `In #${rc.room.name} only, ` : rc.scope === "room" ? "In that room only, " : "Everywhere, ";
    out.push(ibBlock("What changes", `${where}${who} goes from `, ibCode(rc.prev || "?"), " to ", ibCode(rc.role),
      rc.toolset ? [" and its toolset becomes ", ibCode(rc.toolset), " from the next turn."] : ". Its toolset is left as it is.",
      ` ${rc.scope === "room" ? "The bot's own role is unchanged. " : ""}Its model does not change. To revert, set the role again.`));
  }
  out.push(ibBlock("Why you are asked", ibCode(a.tool_name), " has risk tier ", ibCode(a.risk_tier || "ask"),
    bot && bot.approval_policy ? [` under ${who}'s `, ibCode(bot.approval_policy), " approval policy."] : "."));
  out.push(ibGrid([["bot", a.bot_id ? who : ""], ["room", roomLabel(a.room_id)], ["thread", a.thread_id ? shortId(a.thread_id) : ""], ["requested", fmtAgo(a.created_at)]]));
  const actions = el("div", { className: "ib-actions" });
  const mk = (label, cls, approved, scope) => el("button", { type: "button", className: cls, text: label, onClick: () => { for (const b of actions.querySelectorAll("button")) b.disabled = true; resolveApproval(a, approved, scope); } });
  actions.append(mk("Approve once", "btn btn-primary lg", true, "once"), mk("Allow for this thread", "btn lg", true, "thread"), mk(`Allow for ${who}`, "btn lg", true, "bot"), mk("Deny", "btn btn-quiet lg", false, "once"));
  out.push(actions);
  if (rc) out.push(el("div", { className: "ib-foot" }, ["Approving applies the role and records ", el("code", { className: "inline", text: "bot_role_updated" }), "."]));
  return out;
}

function draftDetailNodes(d) {
  const out = [ibKicker(`Draft · ${d.kind} · ${itemSource(d.room_id, d.bot_id)}`, false)];
  const edit = inboxUi.editing && inboxUi.editing.id === d.id ? inboxUi.editing : null;
  if (edit) {
    const title = el("input", { type: "text", value: edit.title, attrs: { "aria-label": "Draft title" } });
    const body = el("textarea", { className: "field code", value: edit.body, attrs: { rows: 14, "aria-label": "Draft body" } });
    title.addEventListener("input", () => { edit.title = title.value; });
    body.addEventListener("input", () => { edit.body = body.value; });
    out.push(fieldRow("Title", title), fieldRow("Body", body, "Markdown. Saved with PATCH /v1/drafts/:id."));
    out.push(el("div", { className: "ib-actions" }, [
      btn("Save", "btn-primary lg", () => saveDraftEdit(d)),
      btn("Cancel", "btn-quiet lg", () => { inboxUi.editing = null; renderInboxBody(); }),
    ]));
    return out;
  }
  out.push(el("h2", { className: "ib-title", text: d.title || d.kind }));
  out.push(el("div", { className: "ib-doc" }, [d.body ? renderMarkdown(d.body) : el("div", { className: "faint", text: "This draft has no body." })]));
  const payload = d.action_payload_json && d.action_payload_json.trim() !== "{}" ? parseJsonSafe(d.action_payload_json) : null;
  if (payload && Object.keys(payload).length) out.push(ibBlock("Action payload", el("pre", { className: "block", text: JSON.stringify(payload, null, 2) })));
  out.push(ibGrid([["bot", d.bot_id ? botLabel(d.bot_id) : ""], ["room", roomLabel(d.room_id)], ["thread", d.thread_id ? shortId(d.thread_id) : ""], ["created", fmtAgo(d.created_at)]]));
  out.push(el("div", { className: "ib-actions" }, [
    btn("Approve & execute", "btn-primary lg", () => executeDraft(d.id)),
    btn("Edit", "lg", () => { inboxUi.editing = { id: d.id, title: d.title || "", body: d.body || "" }; renderInboxBody(); }),
    btn("Discard", "btn-quiet lg", () => discardDraft(d.id)),
  ]));
  out.push(el("div", { className: "ib-foot" }, ["Approve & execute marks the draft ", el("code", { className: "inline", text: "executed" }), " and emits ", el("code", { className: "inline", text: "draft_executed" }), ". Flora does not run it for you."]));
  return out;
}

function handoffDetailNodes(t) {
  const who = botLabel(t.bot_id);
  const note = el("textarea", { className: "field", value: inboxUi.notes.get(t.id) || "", attrs: { rows: 3, id: `ho-note-${t.id}`, placeholder: "Optional note sent with the resume" } });
  note.addEventListener("input", () => inboxUi.notes.set(t.id, note.value));
  const resume = el("button", { type: "button", className: "btn btn-primary lg", text: "Resume" });
  resume.addEventListener("click", () => resumeThread(t, note.value.trim(), resume));
  const room = t.room_id ? getRoomById(t.room_id) : null;
  return [
    ibKicker(`Handoff · ${itemSource(t.room_id, t.bot_id)}`, true),
    el("h2", { className: "ib-title", text: `${who} is paused` }),
    el("div", { className: "ib-text" }, ["Thread status ", ibCode("handoff_required"), t.handoff_note ? `. Handoff note: ${t.handoff_note}` : ". The bot paused and asked for a human to take over."]),
    ibGrid([["thread", shortId(t.id)], ["title", t.title], ["paused", fmtAgo(t.updated_at)]]),
    el("div", { className: "ib-block" }, [el("label", { className: "ib-label", text: `Note for ${who} (optional)`, attrs: { for: note.id } }), note]),
    el("div", { className: "ib-actions" }, [resume, room ? el("a", { className: "btn lg sel", text: `Open #${room.name}`, attrs: { href: `#/room/${encodeURIComponent(room.id)}` } }) : null]),
  ];
}

function auditDetailNodes(r) {
  const detail = r.detail && typeof r.detail === "object" ? r.detail : parseJsonSafe(r.detail_json) || {};
  return [
    el("div", { className: "ib-kicker" }, ["Audit · read-only"]),
    el("h2", { className: "ib-title mono", text: r.event_type }),
    el("div", { className: "ib-grid" }, [
      el("div", { className: "ib-cell" }, [el("div", { className: "ib-label", text: "actor" }), el("div", { className: "mono small", text: r.actor })]),
      el("div", { className: "ib-cell" }, [el("div", { className: "ib-label", text: "when" }), el("div", { text: fmtFull(r.created_at) || r.created_at })]),
      r.bot_id ? el("div", { className: "ib-cell" }, [el("div", { className: "ib-label", text: "bot" }), el("div", { className: "mono small", text: botLabel(r.bot_id) })]) : null,
      r.room_id ? el("div", { className: "ib-cell" }, [el("div", { className: "ib-label", text: "room" }), el("div", { className: "mono small", text: roomLabel(r.room_id) || r.room_id })]) : null,
    ]),
    ibBlock("detail", el("pre", { className: "block", text: JSON.stringify(detail, null, 2) })),
    el("div", { className: "ib-foot" }, ["From ", el("code", { className: "inline", text: "GET /v1/audit" }), ". Entries are never edited from here."]),
  ];
}

async function resumeThread(t, note, btnEl) {
  btnEl.disabled = true;
  try {
    await apiRequest(`/v1/threads/${encodeURIComponent(t.id)}/resume`, { method: "POST", body: note ? { note } : {} });
    inboxUi.notes.delete(t.id);
    showToast(`${botLabel(t.bot_id)} resumed`);
    state.handoffs = state.handoffs.filter((x) => x.id !== t.id);
    state.handoffCount = state.handoffs.length;
    paintInboxBadge();
    renderInboxBody();
    swallow(refreshHandoffs());
  } catch (err) {
    btnEl.disabled = false;
    showToast(err.message, "error");
  }
}

async function saveDraftEdit(d) {
  const e = inboxUi.editing;
  if (!e || e.id !== d.id) return;
  try {
    await apiRequest(`/v1/drafts/${encodeURIComponent(d.id)}`, { method: "PATCH", body: { title: e.title, body: e.body } });
    inboxUi.editing = null;
    showToast("Draft saved");
    await refreshInbox();
  } catch (err) { showToast(err.message, "error"); }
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
const tasksUi = { view: "board", room: "all", drawerId: null, diff: null, confirmRemove: false };
const STATUS_LABEL = { backlog: "To Do", in_progress: "In Progress", in_review: "In Review", blocked: "Blocked", done: "Done" };
const taskById = (id) => state.tasks.find((t) => t.id === id) || null;
const isStale = (t) => state.staleNudged.get(t.id) === t.updated_at;

async function viewTasks() {
  const sel = groupSelect(() => { tasksUi.room = "all"; closeModalsSilently(); swallow(refreshTasks()); });
  const seg = el("div", { className: "seg", attrs: { role: "group", "aria-label": "View" } }, [["board", "Board"], ["deps", "Dependencies"]].map(([k, label]) =>
    el("button", { type: "button", className: "sel", text: label, attrs: { "aria-pressed": tasksUi.view === k ? "true" : "false" }, onClick: () => { tasksUi.view = k; renderTasks(); } })));
  setHead("Tasks", { ruled: true, actions: [sel, seg, btn("New task", "btn-primary", () => toggleNewTask())] });
  const v = mountView();
  v.appendChild(el("div", { id: "new-task-slot" }));
  v.appendChild(el("div", { id: "tasks-body", className: "stack" }));
  if (!state.groups.length) { v.appendChild(el("div", { className: "empty", text: "Create or spawn a group to start a task board." })); return; }
  await refreshTasks();
}

function renderTasks() {
  const host = document.getElementById("tasks-body");
  if (!host) return;
  for (const b of document.querySelectorAll('.head-actions .seg button')) b.setAttribute("aria-pressed", String((b.textContent === "Board") === (tasksUi.view === "board")));
  const rooms = state.rooms.filter((r) => r.group_id === state.selectedGroupId);
  const hasNoRoom = state.tasks.some((t) => !t.room_id);
  const chips = [["all", "All"], ...rooms.map((r) => [r.id, `#${r.name}`]), ...(hasNoRoom ? [["none", "No room"]] : [])];
  if (!chips.some((c) => c[0] === tasksUi.room)) tasksUi.room = "all";
  const filters = el("div", { className: "chips", attrs: { role: "group", "aria-label": "Filter by room" } }, [
    el("span", { className: "ib-label chips-label", text: "Room" }),
    ...chips.map(([k, label]) => el("button", { type: "button", className: "sel chip", text: label, attrs: { "aria-pressed": tasksUi.room === k ? "true" : "false" }, onClick: () => { tasksUi.room = k; renderTasks(); } })),
  ]);
  const visible = state.tasks.filter((t) => tasksUi.room === "all" || (tasksUi.room === "none" ? !t.room_id : t.room_id === tasksUi.room));
  host.replaceChildren(filters, tasksUi.view === "board" ? kanbanNode(visible) : depsNode(visible));
  if (tasksUi.drawerId) renderTaskDrawer();
}
const renderKanban = renderTasks;

function toggleNewTask() {
  const slot = document.getElementById("new-task-slot");
  if (!slot) return;
  if (slot.firstChild) { clearEl(slot); return; }
  if (!state.selectedGroupId) { showToast("Create or select a group first", "warn"); return; }
  const title = el("input", { type: "text", attrs: { placeholder: "Title", required: true } });
  const desc = el("textarea", { className: "field", attrs: { rows: 2, placeholder: "Description (optional)" } });
  const assignee = el("select", { className: "sel-input", attrs: { "aria-label": "Assignee" } }, [el("option", { value: "", text: "(Unassigned)" }), ...state.bots.map((b) => el("option", { value: b.id, text: `@${b.name} (${roleText(b.role)})` }))]);
  const room = el("select", { className: "sel-input", attrs: { "aria-label": "Room" } }, [el("option", { value: "", text: "(No room)" }), ...state.rooms.filter((r) => r.group_id === state.selectedGroupId).map((r) => el("option", { value: r.id, text: `#${r.name}` }))]);
  const status = el("select", { className: "sel-input", attrs: { "aria-label": "Status" } }, KANBAN_COLUMNS.map((c) => el("option", { value: c.apiStatus, text: c.label })));
  const picked = new Set();
  const depChips = state.tasks.map((t) => el("button", { type: "button", className: "sel chip", text: truncate(t.title, 40), attrs: { "aria-pressed": "false" }, onClick: (e) => {
    if (picked.has(t.id)) picked.delete(t.id); else picked.add(t.id);
    e.currentTarget.setAttribute("aria-pressed", picked.has(t.id) ? "true" : "false");
  } }));
  const form = el("form", { className: "card" }, [
    el("div", { className: "form-grid" }, [
      fieldRow("Title", title),
      fieldRow("Description", desc),
      el("div", { className: "toolbar" }, [assignee, room, status]),
      depChips.length ? el("div", { className: "field-row" }, [el("label", { text: "Depends on" }), el("div", { className: "chips" }, depChips), el("div", { className: "hint", text: "Prerequisite tasks. This task unlocks when all of them are done." })]) : null,
    ]),
    el("div", { className: "form-actions" }, [btn("Cancel", "btn-quiet", () => clearEl(slot)), el("button", { type: "submit", className: "btn btn-primary", text: "Create task" })]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = { group: state.selectedGroupId, title: title.value.trim(), description: desc.value.trim(), status: status.value };
    if (assignee.value) payload.assignee = assignee.value;
    if (room.value) payload.room = room.value;
    try {
      const res = await apiRequest("/v1/tasks", { method: "POST", body: payload });
      const newId = res && res.task && res.task.id;
      let failed = 0;
      for (const dep of picked) {
        try { await apiRequest(`/v1/tasks/${encodeURIComponent(newId)}/deps`, { method: "POST", body: { depends_on: dep } }); } catch (err) { failed += 1; showToast(err.message, "error"); }
      }
      clearEl(slot);
      await refreshTasks();
      showToast(failed ? "Task created, some dependencies failed" : "Task created", failed ? "warn" : "info");
    } catch (err) { showToast(err.message, "error"); }
  });
  slot.appendChild(form);
  title.focus();
}

function taskCardNode(t) {
  const col = KANBAN_COLUMNS.find((c) => c.key === normalizeTaskColumnKey(t.status)) || KANBAN_COLUMNS[0];
  const assignee = t.assignee_bot_id ? getBotById(t.assignee_bot_id) : null;
  const reviewer = t.reviewer_bot_id ? getBotById(t.reviewer_bot_id) : null;
  const room = t.room_id ? getRoomById(t.room_id) : null;
  const deps = (t.depends_on || []).map((id) => taskById(id) || { id, title: shortId(id), status: "unknown" });
  const waiting = t.status === "done" ? [] : deps.filter((d) => d.status !== "done");
  const unblocks = t.status === "done" ? [] : state.tasks.filter((x) => (x.depends_on || []).includes(t.id));
  const actions = [];
  if (col.next) actions.push(btn(`${col.nextLabel} →`, "sel btn-sm", () => advanceTask(t.id, col.next)));
  if (col.key !== "blocked" && col.key !== "done") actions.push(btn("Block", "sel btn-sm btn-quiet", () => advanceTask(t.id, "blocked")));
  actions.push(btn("Details", "sel btn-sm btn-quiet", () => openTaskDrawer(t.id)));
  return el("article", { className: "task-card", attrs: { "data-task-id": t.id } }, [
    el("div", { className: "tc-top" }, [el("span", { className: "mono faint small", text: shortId(t.id) }), el("span", { className: "muted small", text: room ? `#${room.name}` : "" })]),
    el("button", { type: "button", className: "tc-title", text: t.title, onClick: () => openTaskDrawer(t.id) }),
    el("div", { className: "tc-who" }, [el("span", { className: "avatar sm", attrs: { "aria-hidden": "true" }, text: assignee ? botInitial(assignee.name) : "?" }), assignee ? `@${assignee.name}` : "unassigned"]),
    waiting.length ? el("div", { className: "tc-warn", text: `waits on ${waiting.map((d) => truncate(d.title, 30)).join(", ")}` }) : null,
    unblocks.length ? el("div", { className: "tc-note", text: `unblocks ${unblocks.map((d) => truncate(d.title, 30)).join(", ")}` }) : null,
    reviewer ? el("div", { className: "tc-note", text: `reviewer @${reviewer.name}` }) : null,
    t.git_branch ? el("div", { className: "tc-path", text: t.git_branch }) : null,
    t.worktree_path ? el("div", { className: "tc-path", text: t.worktree_path }) : null,
    isStale(t) ? el("div", { className: "tc-stale" }, [el("span", { className: "mono", text: "stale · nudged" }), el("span", { text: `${STATUS_LABEL[t.status] || t.status} for over 4h with no update, so the watcher emitted stale_task_nudge. Any change clears it.` })]) : null,
    el("div", { className: "a" }, actions),
  ]);
}

function kanbanNode(tasks) {
  return el("div", { className: "kanban", id: "kanban" }, KANBAN_COLUMNS.map((col) => {
    const colTasks = tasks.filter((t) => normalizeTaskColumnKey(t.status) === col.key);
    return el("section", { className: "kanban-col", attrs: { "aria-label": col.label } }, [
      el("div", { className: `kanban-head${col.key === "blocked" ? " warn" : ""}` }, [el("span", { text: col.label }), el("span", { text: String(colTasks.length) })]),
      ...(colTasks.length ? colTasks.map(taskCardNode) : [el("div", { className: "kanban-empty", text: "No tasks" })]),
    ]);
  }));
}

function depsNode(tasks) {
  const ids = new Set(tasks.map((t) => t.id));
  const level = new Map();
  const visiting = new Set();
  const lvl = (t) => {
    if (level.has(t.id)) return level.get(t.id);
    if (visiting.has(t.id)) return 0;
    visiting.add(t.id);
    let n = 0;
    for (const d of t.depends_on || []) { const dt = taskById(d); if (dt) n = Math.max(n, lvl(dt) + 1); }
    visiting.delete(t.id);
    level.set(t.id, n);
    return n;
  };
  const linked = tasks.filter((t) => (t.depends_on || []).length || state.tasks.some((x) => (x.depends_on || []).includes(t.id)));
  if (!linked.length) return el("div", { className: "empty", text: "No task has dependencies yet. Add some with Depends on in the New task form." });
  linked.sort((a, b) => lvl(a) - lvl(b) || String(a.created_at).localeCompare(String(b.created_at)));
  return el("div", { className: "deps" }, [
    el("p", { className: "muted", text: "A task unlocks (task_unlocked) when every task it depends on is done. Blocked tasks then return to To Do." }),
    el("ol", { className: "dep-list" }, linked.map((t, i) => {
      const assignee = t.assignee_bot_id ? getBotById(t.assignee_bot_id) : null;
      const room = t.room_id ? getRoomById(t.room_id) : null;
      return el("li", { className: "dep-item" }, [
        el("div", { className: "dep-rail", attrs: { "aria-hidden": "true" } }, [el("span", { className: `dep-dot ${t.status}` }), i < linked.length - 1 ? el("span", { className: "dep-line" }) : null]),
        el("div", { className: "dep-body" }, [
          el("div", { className: "dep-h" }, [el("span", { className: "mono faint small", text: shortId(t.id) }), el("button", { type: "button", className: "tc-title", text: t.title, onClick: () => openTaskDrawer(t.id) })]),
          el("div", { className: "dep-m" }, [
            el("span", { className: t.status === "blocked" ? "warn-text" : t.status === "backlog" ? "faint" : "accent-text", text: (STATUS_LABEL[t.status] || t.status).toLowerCase() }),
            room ? el("span", { text: `#${room.name}` }) : null,
            el("span", { text: assignee ? `@${assignee.name}` : "unassigned" }),
            (t.depends_on || []).length ? el("span", { className: "mono faint", text: `depends_on: ${(t.depends_on || []).map((d) => { const dt = taskById(d); return dt ? truncate(dt.title, 28) : shortId(d); }).join(", ")}` }) : null,
          ]),
        ]),
      ]);
    })),
  ]);
}

async function advanceTask(id, status) {
  try {
    const res = await apiRequest(`/v1/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } });
    await refreshTasks();
    const n = (res.unlocked || []).length;
    showToast(`Task moved to ${status.replace(/_/g, " ")}${n ? `, unlocked ${n}` : ""}`);
  } catch (err) { showToast(err.message, "error"); }
}

// ---- task drawer: details, worktree, diff
function openTaskDrawer(id) {
  tasksUi.drawerId = id;
  tasksUi.diff = null;
  tasksUi.confirmRemove = false;
  modalReturnFocus = document.activeElement;
  renderTaskDrawer();
}

function closeTaskDrawer() {
  tasksUi.drawerId = null;
  tasksUi.diff = null;
  closeModalsSilently();
}

function renderTaskDrawer() {
  const t = tasksUi.drawerId ? taskById(tasksUi.drawerId) : null;
  if (!t) { if (tasksUi.drawerId) closeTaskDrawer(); return; }
  const assignee = t.assignee_bot_id ? getBotById(t.assignee_bot_id) : null;
  const reviewer = t.reviewer_bot_id ? getBotById(t.reviewer_bot_id) : null;
  const room = t.room_id ? getRoomById(t.room_id) : null;
  const deps = (t.depends_on || []).map((id) => taskById(id) || { id, title: shortId(id), status: "unknown" });
  const unlocks = state.tasks.filter((x) => (x.depends_on || []).includes(t.id));
  const status = el("select", { className: "sel-input", attrs: { "aria-label": "Status" } }, KANBAN_COLUMNS.map((c) => el("option", { value: c.apiStatus, text: c.label })));
  status.value = t.status;
  status.addEventListener("change", () => advanceTask(t.id, status.value));
  const depLine = (d) => el("div", { className: "dep-row" }, [el("span", { className: `dep-dot ${d.status}`, attrs: { "aria-hidden": "true" } }), el("button", { type: "button", className: "tc-title", text: d.title, onClick: () => { if (taskById(d.id)) openTaskDrawer(d.id); } }), el("span", { className: "faint small", text: (STATUS_LABEL[d.status] || d.status).toLowerCase() })]);
  const wt = [];
  if (t.worktree_path) {
    const diffBox = el("div", { className: "drawer-diff" });
    if (tasksUi.diff) diffBox.appendChild(diffNode(tasksUi.diff));
    wt.push(
      el("div", { className: "tc-path", text: t.worktree_path }),
      el("div", { className: "toolbar" }, [
        btn(tasksUi.diff ? "Reload diff" : "View diff", "", () => loadTaskDiff(t.id)),
        tasksUi.confirmRemove
          ? el("span", { className: "toolbar" }, [btn("Remove worktree", "btn-primary", () => removeTaskWorktree(t.id)), btn("Cancel", "btn-quiet", () => { tasksUi.confirmRemove = false; renderTaskDrawer(); })])
          : btn("Remove worktree", "btn-quiet", () => { tasksUi.confirmRemove = true; renderTaskDrawer(); }),
      ]),
      diffBox,
    );
  } else {
    wt.push(el("div", { className: "note faint", text: "No worktree yet. Creating one checks out a branch for this task in the group's repo." }), el("div", { className: "toolbar" }, [btn("Create worktree", "", () => createTaskWorktree(t.id))]));
  }
  const body = el("div", { className: "drawer-body" }, [
    el("div", { className: "mono faint small", text: t.id }),
    el("h2", { className: "ib-title", id: "drawer-title", text: t.title }),
    el("div", { className: "toolbar" }, [status, isStale(t) ? el("span", { className: "tag warn", text: "stale · nudged" }) : null]),
    t.description ? el("div", { className: "ib-text", text: t.description }) : null,
    ibGrid([["room", room ? `#${room.name}` : ""], ["assignee", assignee ? `@${assignee.name}` : "unassigned"], ["reviewer", reviewer ? `@${reviewer.name}` : ""], ["created by", t.created_by || ""], ["created", fmtAgo(t.created_at)], ["updated", fmtAgo(t.updated_at)]]),
    deps.length ? el("div", { className: "ib-block" }, [el("div", { className: "ib-label", text: "Depends on" }), ...deps.map(depLine)]) : null,
    unlocks.length ? el("div", { className: "ib-block" }, [el("div", { className: "ib-label", text: "Unlocks" }), ...unlocks.map(depLine)]) : null,
    el("div", { className: "ib-block" }, [el("div", { className: "ib-label", text: "Git" }), t.git_branch ? el("div", { className: "tc-path", text: `branch ${t.git_branch}` }) : el("div", { className: "faint small", text: "No branch recorded." }), ...wt]),
  ]);
  const closeBtn = el("button", { type: "button", className: "sel icon-btn", attrs: { "aria-label": "Close" }, title: "Close", onClick: closeTaskDrawer }, [icon("close")]);
  const drawer = el("aside", { className: "drawer", attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "drawer-title" } }, [el("div", { className: "drawer-head" }, [el("span", { className: "faint small", text: "Task" }), closeBtn]), body]);
  const scrim = el("div", { className: "scrim drawer-scrim" }, [drawer]);
  scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) closeTaskDrawer(); });
  const prevScroll = document.querySelector(".drawer-body") ? document.querySelector(".drawer-body").scrollTop : 0;
  $("modal-root").replaceChildren(scrim);
  body.scrollTop = prevScroll;
}

function diffNode(text) {
  if (!String(text).trim()) return el("div", { className: "faint small", text: "No uncommitted changes in the worktree." });
  const lines = String(text).split("\n").map((ln) => el("div", { className: ln.startsWith("+") && !ln.startsWith("+++") ? "dl add" : ln.startsWith("-") && !ln.startsWith("---") ? "dl del" : ln.startsWith("@@") ? "dl hunk" : "dl", text: ln || " " }));
  return el("div", { className: "diff", attrs: { role: "region", "aria-label": "Task diff" } }, lines);
}

async function loadTaskDiff(id) {
  try {
    const res = await apiRequest(`/v1/tasks/${encodeURIComponent(id)}/diff`);
    tasksUi.diff = res.diff || "";
    renderTaskDrawer();
  } catch (err) { showToast(err.message, "error"); }
}

async function createTaskWorktree(id) {
  try {
    await apiRequest(`/v1/tasks/${encodeURIComponent(id)}/worktree`, { method: "POST" });
    showToast("Worktree created");
    await refreshTasks();
  } catch (err) { showToast(err.message, "error"); }
}

async function removeTaskWorktree(id) {
  try {
    await apiRequest(`/v1/tasks/${encodeURIComponent(id)}/worktree`, { method: "DELETE" });
    tasksUi.confirmRemove = false;
    tasksUi.diff = null;
    showToast("Worktree removed");
    await refreshTasks();
  } catch (err) { showToast(err.message, "error"); }
}

// ============================================================ Rooms (groups + rooms list)
const roomsUi = { filter: "all", query: "", members: new Map(), spend: new Map() };

async function viewRooms() {
  const search = el("input", { type: "text", className: "search", value: roomsUi.query, attrs: { placeholder: "Search rooms", "aria-label": "Search rooms" } });
  search.addEventListener("input", () => { roomsUi.query = search.value; renderRoomsBody(); });
  setHead("Rooms", { actions: [
    search,
    btn("Spawn from blueprint", "sel", () => openNewRoomDialog("bp")),
    btn("New group", "sel", () => openGroupModal()),
    btn("New room", "btn-primary", () => openNewRoomDialog("blank")),
  ] });
  await refreshGroupsAndRooms();
  const v = mountView();
  v.id = "rooms-body";
  renderRoomsBody();
  // Members (lead, overrides) and per-group spend need extra calls; fill in as they arrive.
  const [mem, spend] = await Promise.all([
    Promise.all(state.rooms.map((r) => apiRequest(`/v1/rooms/${encodeURIComponent(r.id)}`).then((d) => [r.id, d.members || []]).catch(() => null))),
    Promise.all(state.groups.map((g) => apiRequest(`/v1/groups/${encodeURIComponent(g.id)}/standup`).then((d) => [g.id, Number(d.estimated_usd || 0)]).catch(() => null))),
  ]);
  roomsUi.members = new Map(mem.filter(Boolean));
  roomsUi.spend = new Map(spend.filter(Boolean));
  renderRoomsBody();
}

function roomCard(r) {
  const members = roomsUi.members.get(r.id) || [];
  const lead = r.lead_bot_id ? getBotById(r.lead_bot_id) : null;
  const overrides = members.map((m) => ({ m, bot: getBotById(m.bot_id) })).filter(({ m, bot }) => bot && m.role && m.role !== bot.role && !(m.bot_id === r.lead_bot_id && m.role === "lead"));
  const limits = [`max_hops ${r.max_hops}`, typeof r.budget_usd_limit === "number" ? `budget ${fmtUsd(r.budget_usd_limit)}` : null].filter(Boolean).join(" · ");
  const pause = el("button", { type: "button", className: "sel btn btn-sm btn-quiet", text: r.paused ? "Resume" : "Pause", attrs: { "aria-label": `${r.paused ? "Resume" : "Pause"} #${r.name}` } });
  pause.addEventListener("click", async () => {
    try {
      await apiRequest(`/v1/rooms/${encodeURIComponent(r.id)}/pause`, { method: "POST", body: { paused: !r.paused } });
      await refreshGroupsAndRooms();
      renderRoomsBody();
    } catch (err) { showToast(err.message, "error"); }
  });
  return el("article", { className: "room-card" }, [
    el("div", { className: "rc-head" }, [
      el("h3", {}, [el("span", { className: "faint", text: "#" }), r.name]),
      el("span", { className: "rc-status" }, [el("span", { className: `dot${r.paused ? " warn" : ""}`, attrs: { "aria-hidden": "true" } }), r.paused ? "paused" : "active"]),
    ]),
    r.purpose ? el("p", { className: "rc-purpose", text: r.purpose }) : null,
    el("div", { className: "rc-people" }, [
      el("span", { className: "avatars" }, members.map((m) => { const b = getBotById(m.bot_id); return el("span", { className: "avatar sm", title: b ? `@${b.name}` : "", text: botInitial(b ? b.name : "?") }); })),
      lead ? el("span", { className: "faint small" }, ["lead ", el("span", { className: "mono", text: `@${lead.name}` })]) : el("span", { className: "faint small", text: members.length ? "no lead" : "" }),
    ]),
    ...overrides.map(({ m, bot }) => el("div", { className: "rc-override small muted" }, [el("span", { className: "mono", text: `@${bot.name} ${m.role}` }), el("span", { className: "faint-tag", text: "room override" }), el("span", { className: "faint", text: `bot role ${roleText(bot.role)}` })])),
    el("div", { className: "rc-limits", text: limits }),
    el("div", { className: "rc-foot" }, [
      el("span", { className: "faint small", text: `${members.length} member${members.length === 1 ? "" : "s"}` }),
      el("span", { className: "spacer" }), pause,
      el("a", { className: "sel btn btn-sm", attrs: { href: `#/room/${encodeURIComponent(r.id)}`, "aria-label": `Open #${r.name}` }, text: "Open" }),
    ]),
  ]);
}

function renderRoomsBody() {
  const v = document.getElementById("rooms-body");
  if (!v) return;
  const q = roomsUi.query.trim().toLowerCase();
  const loose = state.rooms.filter((r) => !r.group_id);
  if (roomsUi.filter !== "all" && roomsUi.filter !== "_loose" && !getGroupById(roomsUi.filter)) roomsUi.filter = "all";
  const chips = [["all", "All"], ...state.groups.map((g) => [g.id, g.name]), ...(loose.length ? [["_loose", "Ungrouped"]] : [])];
  const chipRow = el("div", { className: "chips", attrs: { role: "group", "aria-label": "Filter by group" } }, chips.map(([key, label]) => {
    const b = el("button", { type: "button", className: "sel chip", text: label, attrs: { "aria-pressed": String(roomsUi.filter === key) } });
    b.addEventListener("click", () => { roomsUi.filter = key; renderRoomsBody(); });
    return b;
  }));
  const match = (r, gname) => !q || `${r.name} ${r.purpose || ""} ${gname}`.toLowerCase().includes(q);
  const sections = [];
  for (const g of state.groups) {
    if (roomsUi.filter !== "all" && roomsUi.filter !== g.id) continue;
    const rooms = state.rooms.filter((r) => r.group_id === g.id && match(r, g.name));
    if (q && !rooms.length) continue;
    const spent = roomsUi.spend.get(g.id);
    const limit = typeof g.budget_usd_limit === "number" ? g.budget_usd_limit : null;
    const pct = limit && spent != null ? Math.min(100, (spent / limit) * 100) : 0;
    sections.push(el("section", { className: "rg", attrs: { "aria-label": g.name } }, [
      el("div", { className: "rg-head" }, [
        el("h2", { text: g.name }),
        g.repo_path ? el("span", { className: "mono faint small", text: g.repo_path }) : null,
        g.blueprint ? el("span", { className: "mono faint small", text: `blueprint ${g.blueprint}` }) : null,
        el("span", { className: "rg-budget small muted" }, [
          limit != null ? el("span", { className: "minibar", attrs: { "aria-hidden": "true" } }, [el("span", { attrs: { style: `width:${pct}%` } })]) : null,
          spent == null && limit == null ? "" : limit != null ? `${fmtUsd(spent || 0)} of ${fmtUsd(limit)}` : `${fmtUsd(spent)} spent`,
        ]),
        el("a", { className: "small muted", text: "Task board →", attrs: { href: "#/tasks" }, onClick: () => { state.selectedGroupId = g.id; } }),
        el("a", { className: "small muted", text: "Standup →", attrs: { href: `#/standup/${encodeURIComponent(g.id)}` } }),
      ]),
      g.description ? el("div", { className: "note", text: g.description }) : null,
      rooms.length ? el("div", { className: "rg-grid" }, rooms.map(roomCard)) : el("div", { className: "empty", text: "No rooms in this group." }),
    ]));
  }
  if (roomsUi.filter === "all" || roomsUi.filter === "_loose") {
    const rooms = loose.filter((r) => match(r, "ungrouped"));
    if (rooms.length) sections.push(el("section", { className: "rg", attrs: { "aria-label": "Ungrouped" } }, [el("div", { className: "rg-head" }, [el("h2", { text: "Ungrouped" })]), el("div", { className: "rg-grid" }, rooms.map(roomCard))]));
  }
  const kids = [chipRow, ...sections];
  if (!sections.length) kids.push(el("p", { className: "empty", text: !state.groups.length && !loose.length ? "No groups or rooms yet. Spawn a blueprint to start." : "No rooms match." }));
  v.replaceChildren(...kids);
}

// ============================================================ Bots
// Toolset contents mirror tools/toolsets.colibri (unknown toolsets fall back to readonly; ops is an alias of coding).
const TS_READONLY = ["read_file", "list_dir", "glob", "grep", "memory_read", "recall_history", "blackboard_read", "set_role"];
const TS_COLLAB = ["send_to_room", "blackboard_read", "blackboard_write", "task_update"];
const TS_CODING = ["read_file", "write_file", "edit_file", "list_dir", "glob", "grep", "run_shell", "http_fetch", "connector_list", "connector_call", "browser_open", "browser_snapshot", "browser_act", "memory_read", "memory_update", "recall_history", "skill_save", "draft_create", "request_handoff", "set_role"];
const TS_RESEARCH = ["read_file", "list_dir", "glob", "grep", "http_fetch", "connector_list", "connector_call", "browser_open", "browser_snapshot", "browser_act", "memory_read", "memory_update", "recall_history", "skill_save", "draft_create", "request_handoff", "set_role"];
const TS_COORD_EXTRA = ["list_peers", "manage_bot", "manage_group", "manage_room", "manage_task", "post_to_room", "relay_to_peer", "summarize_group"];
function toolsetTools(name) {
  const k = String(name || "").trim().toLowerCase();
  const lists = k === "coding" || k === "ops" ? [TS_CODING, TS_COLLAB] : k === "research" ? [TS_RESEARCH, TS_COLLAB] : k === "coordinator" ? [TS_CODING, TS_COLLAB, TS_COORD_EXTRA] : [TS_READONLY];
  return [...new Set(lists.flat())];
}

const botsUi = {
  tab: "soul", status: new Map(), rooms: new Map(), profile: null, recallQ: "", recall: null, usage: null,
  role: null, confirmDelete: false, popAbort: null, recallTimer: null,
};
const BOT_TABS = [["soul", "SOUL.md"], ["memory", "MEMORY.md"], ["skills", "Skills"], ["recall", "Recall"], ["usage", "Usage"]];
const THREAD_RANK = ["handoff_required", "waiting_approval", "running", "paused"];
const enc = encodeURIComponent;
const selectedBot = () => getBotById(state.selectedBotId);

// Status comes from real thread statuses (GET /v1/bots/:id/threads) plus pending approvals; no thread means idle.
function botStatusOf(bot) {
  const s = botsUi.status.get(bot.id) || "idle";
  if (s === "idle" && state.approvals.some((a) => a.bot_id === bot.id)) return "waiting_approval";
  return s;
}
const statusDot = (s) => `dot${s === "idle" ? "" : s === "running" ? " ok" : " warn"}`;

// Rooms each bot belongs to, with the room-scoped role, plus thread status per bot.
async function loadBotsMeta() {
  await refreshGroupsAndRooms();
  const [lists, mem] = await Promise.all([
    Promise.all(state.bots.map((b) => apiRequest(`/v1/bots/${enc(b.id)}/threads`).then((r) => [b.id, r.threads || []]).catch(() => [b.id, []]))),
    Promise.all(state.rooms.map((r) => apiRequest(`/v1/rooms/${enc(r.id)}`).then((d) => [r, d.members || []]).catch(() => [r, []]))),
  ]);
  botsUi.status = new Map(lists.map(([id, threads]) => {
    const found = THREAD_RANK.find((s) => threads.some((t) => t.status === s));
    return [id, found || "idle"];
  }));
  const byBot = new Map();
  for (const [room, members] of mem) {
    state.roomMembers.set(room.id, members);
    for (const m of members) {
      if (!byBot.has(m.bot_id)) byBot.set(m.bot_id, []);
      byBot.get(m.bot_id).push({ room, role: m.role });
    }
  }
  botsUi.rooms = byBot;
}

// A non-empty member role that differs from the bot's own role is the role text used inside that room
// (harness/native_loop.colibri). Toolset and model are bot-wide.
function botOverrides(bot) {
  if (bot.is_coordinator) return [];
  return (botsUi.rooms.get(bot.id) || []).filter((m) => m.role && m.role !== bot.role && m.role.toLowerCase() !== "coordinator");
}

function botGroupName(bot) {
  const ms = botsUi.rooms.get(bot.id) || [];
  for (const m of ms) {
    const g = m.room.group_id ? getGroupById(m.room.group_id) : null;
    if (g) return g.name;
  }
  return ms.length ? "No group" : "Not in a room";
}

async function viewBots() {
  await refreshBots();
  const arg = state.route.arg;
  const wanted = arg ? getBotById(arg) || getBotByName(arg) : null;
  if (wanted && wanted.id !== state.selectedBotId) { state.selectedBotId = wanted.id; resetBotSelection(); }
  setHead("Bots", { ruled: true, sub: `${state.bots.length} bot${state.bots.length === 1 ? "" : "s"}`, actions: [btn("Switch models", "sel", () => openModelSwitcher("all")), btn("New bot", "btn-primary", () => openBotModal())] });
  const scroll = $("main-scroll");
  scroll.className = "pane main-scroll flush";
  scroll.replaceChildren(el("div", { className: `inbox${wanted && isCompact() ? " show-detail" : ""}`, id: "bots-body" }, [
    paneBar("Bots"),
    el("section", { className: "inbox-list", attrs: { "aria-label": "Bots roster" } }, [el("div", { className: "bots-roster pane", id: "bots-roster" })]),
    el("section", { className: "inbox-detail pane", id: "bot-pane", attrs: { "aria-label": "Bot profile" } }),
  ]));
  await loadBotsMeta();
  renderBotsRoster();
  renderBotPane();
}

// Re-reads bots, rooms and statuses and repaints the roster and profile header without touching the open editor.
async function refreshBotsView() {
  if (state.route.name !== "bots" || !document.getElementById("bots-roster")) return;
  try {
    await refreshBots();
    await loadBotsMeta();
    if (!document.getElementById("bots-roster")) return;
    if (!selectedBot()) { resetBotSelection(); renderBotsRoster(); renderBotPane(); return; }
    renderBotsRoster();
    renderBotHead();
  } catch { /* transient */ }
}

function resetBotSelection() {
  botsUi.profile = null; botsUi.recall = null; botsUi.usage = null; botsUi.recallQ = "";
  botsUi.role = null; botsUi.confirmDelete = false;
}

function setSub() {
  const head = $("main-head");
  const sub = head && head.querySelector(".sub");
  if (sub) sub.textContent = `${state.bots.length} bot${state.bots.length === 1 ? "" : "s"}`;
}

function renderBotsRoster() {
  const host = document.getElementById("bots-roster");
  if (!host) return;
  const prev = host.scrollTop;
  setSub();
  const order = [...state.groups.map((g) => g.name), "No group", "Not in a room"];
  const groups = new Map();
  for (const b of state.bots) {
    const g = botGroupName(b);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(b);
  }
  const names = [...groups.keys()].sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)));
  const kids = [];
  for (const g of names) {
    kids.push(el("div", { className: "bot-group", text: g }));
    for (const b of groups.get(g)) {
      const status = botStatusOf(b);
      const row = el("button", { type: "button", className: "sel bot-row", attrs: { "aria-current": b.id === state.selectedBotId ? "true" : "false", "data-bot": b.id, title: status } }, [
        el("span", { className: statusDot(status), attrs: { "aria-hidden": "true" } }),
        el("span", { className: "main" }, [
          el("span", { className: "l1" }, [el("span", { className: "mono name", text: `@${b.name}` }), el("span", { className: "role", text: roleText(b.role) })]),
          el("span", { className: "eng mono", text: `${b.engine || "native"} · ${b.model}` }),
        ]),
      ]);
      row.addEventListener("click", () => { selectBot(b.id); openDetail(document.getElementById("bots-body")); });
      kids.push(row);
    }
  }
  if (!state.bots.length) kids.push(el("div", { className: "inbox-empty", text: "No bots registered. Create one to get started." }));
  host.replaceChildren(...kids);
  host.scrollTop = prev;
}

function selectBot(id) {
  if (id === state.selectedBotId) return;
  state.selectedBotId = id;
  resetBotSelection();
  closeRolePop();
  state.route = { name: "bots", arg: id };
  try { history.replaceState(null, "", `#/bots/${enc(id)}`); } catch { /* ignore */ }
  renderBotsRoster();
  renderBotPane();
}

function renderBotPane() {
  const host = document.getElementById("bot-pane");
  if (!host) return;
  const bot = selectedBot();
  if (!bot) { closeDetail(document.getElementById("bots-body")); host.replaceChildren(el("div", { className: "inbox-clear" }, [el("div", { className: "muted", text: "Pick a bot to see its profile." })])); return; }
  host.replaceChildren(el("div", { className: "ib-inner bot-inner" }, [
    el("div", { className: "bot-head", id: "bot-head" }),
    el("div", { className: "bot-tabs", id: "bot-tabs", attrs: { role: "tablist", "aria-label": "Profile sections" } }),
    el("div", { className: "bot-panel", id: "bot-panel", attrs: { role: "tabpanel" } }),
  ]));
  renderBotHead();
  renderBotTabs();
  renderBotPanel();
}

function renderBotTabs() {
  const host = document.getElementById("bot-tabs");
  if (!host) return;
  host.replaceChildren(...BOT_TABS.map(([key, label]) => el("button", { type: "button", className: "sel tab", text: label, attrs: { role: "tab", "aria-selected": String(botsUi.tab === key) }, onClick: () => { botsUi.tab = key; renderBotTabs(); renderBotPanel(); } })));
}

function closeRolePop() {
  botsUi.role = null;
  if (botsUi.popAbort) { botsUi.popAbort.abort(); botsUi.popAbort = null; }
}

function openRolePop(bot) {
  botsUi.role = { text: bot.role || "", scope: "bot", toolset: bot.toolset === "coordinator" ? "readonly" : bot.toolset, model: "" };
  if (botsUi.popAbort) botsUi.popAbort.abort();
  botsUi.popAbort = new AbortController();
  const sig = { signal: botsUi.popAbort.signal };
  document.addEventListener("click", () => { closeRolePop(); renderBotHead(); }, sig);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeRolePop(); renderBotHead(); } }, sig);
}

function botRoleIn(bot, scope) {
  if (scope === "bot") return bot.role || "";
  const m = (botsUi.rooms.get(bot.id) || []).find((x) => x.room.id === scope);
  return m ? m.role : bot.role || "";
}

function rolePopNode(bot) {
  const r = botsUi.role;
  const ms = botsUi.rooms.get(bot.id) || [];
  const cur = botRoleIn(bot, r.scope);
  const repaint = () => renderBotHead();
  const apply = btn("Apply", "btn-primary", () => swallow(applyBotRole(bot)));
  const valid = () => { const t = r.text.trim(); return t.length > 0 && t.length <= 200 && !/[\r\n]/.test(t) && t.toLowerCase() !== "coordinator"; };
  const changed = () => r.text.trim() !== cur || r.toolset !== bot.toolset || !!r.model.trim();
  const sync = () => { apply.disabled = !(valid() && changed()); };
  const role = el("input", { type: "text", className: "role-input", value: r.text, attrs: { placeholder: "e.g. invoice pagination researcher: find how other APIs paginate", "aria-label": "Role", maxlength: 200, autocomplete: "off" } });
  role.addEventListener("input", () => { r.text = role.value; sync(); });
  const toolset = el("select", { className: "sel-input", attrs: { "aria-label": "Toolset" } }, SELF_TOOLSETS.map((t) => el("option", { value: t, text: t })));
  toolset.value = SELF_TOOLSETS.includes(r.toolset) ? r.toolset : "readonly";
  toolset.addEventListener("change", () => { r.toolset = toolset.value; sync(); });
  const model = el("input", { type: "text", className: "mono", value: r.model, attrs: { list: "model-list", placeholder: `model or @alias (now ${bot.model})`, "aria-label": "Model (optional)", autocomplete: "off" } });
  model.addEventListener("input", () => { r.model = model.value; sync(); });
  const scopes = [["bot", "bot"], ...ms.map((m) => [m.room.id, roomLabel(m.room.id) || `#${m.room.name}`])];
  const scopeRow = el("div", { className: "scopes", attrs: { role: "group", "aria-label": "Scope" } }, [
    el("span", { className: "faint small", text: "scope" }),
    ...scopes.map(([key, label]) => el("button", { type: "button", className: "sel chip mono", text: label, attrs: { "aria-pressed": String(r.scope === key) }, onClick: () => { r.scope = key; r.text = botRoleIn(bot, key); repaint(); } })),
  ]);
  const note = r.scope === "bot"
    ? "PATCH /v1/bots/:id. Applies at once with no approval and is recorded in the audit log as bot_role_updated. The role is free text. Toolset and model apply to the bot everywhere."
    : "POST /v1/rooms/:id/members. Applies at once with no approval. Only the role text is room-specific; toolset and model still apply to the bot everywhere.";
  sync();
  const pop = el("div", { className: "popover down role-pop", attrs: { role: "dialog", "aria-label": `Set role for @${bot.name}` } }, [role, el("div", { className: "field-row" }, [el("label", { className: "faint small", text: "toolset" }), toolset]), model, scopeRow, el("div", { className: "note faint small", text: note }), apply]);
  pop.addEventListener("click", (e) => e.stopPropagation());
  return pop;
}

async function applyBotRole(bot) {
  const r = botsUi.role;
  if (!r) return;
  const text = r.text.trim();
  const model = r.model.trim();
  const toolsetChanged = r.toolset !== bot.toolset;
  try {
    if (r.scope === "bot") {
      const body = { role: text };
      if (toolsetChanged) body.toolset = r.toolset;
      if (model) body.model = model;
      await apiRequest(`/v1/bots/${enc(bot.id)}`, { method: "PATCH", body });
    } else {
      await apiRequest(`/v1/rooms/${enc(r.scope)}/members`, { method: "POST", body: { bot: bot.id, role: text } });
      const body = {};
      if (toolsetChanged) body.toolset = r.toolset;
      if (model) body.model = model;
      if (Object.keys(body).length) await apiRequest(`/v1/bots/${enc(bot.id)}`, { method: "PATCH", body });
    }
    const where = r.scope === "bot" ? "" : ` in ${roomLabel(r.scope)}`;
    closeRolePop();
    await refreshBotsView();
    showToast(`@${bot.name} is now ${text}${where}`);
  } catch (err) { showToast(err.message, "error"); }
}

async function deleteBot(bot) {
  try {
    await apiRequest(`/v1/bots/${enc(bot.id)}`, { method: "DELETE" });
    botsUi.confirmDelete = false;
    showToast(`Deleted @${bot.name}`);
    await refreshBots();
    resetBotSelection();
    await refreshBotsView();
  } catch (err) { showToast(err.message, "error"); }
}

function renderBotHead() {
  const host = document.getElementById("bot-head");
  const bot = selectedBot();
  if (!host || !bot) return;
  const status = botStatusOf(bot);
  const ms = botsUi.rooms.get(bot.id) || [];
  const overrides = botOverrides(bot);
  const tools = toolsetTools(bot.toolset);

  const actions = el("div", { className: "bot-actions" });
  if (bot.is_coordinator) {
    actions.appendChild(el("span", { className: "faint small", text: "coordinator role is fixed" }));
  } else {
    const roleBtn = el("button", { type: "button", className: "sel btn", text: "Set role", attrs: { "aria-haspopup": "dialog", "aria-expanded": String(!!botsUi.role) } });
    roleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (botsUi.role) closeRolePop(); else openRolePop(bot);
      renderBotHead();
    });
    actions.appendChild(el("div", { className: "nr-pop-wrap" }, [roleBtn, botsUi.role ? rolePopNode(bot) : null]));
  }
  actions.appendChild(btn("Switch model", "sel", () => openModelSwitcher("bot", bot.id)));
  if (!bot.is_coordinator) {
    if (botsUi.confirmDelete) {
      actions.append(btn(`Delete @${bot.name}`, "btn-danger", () => swallow(deleteBot(bot))), btn("Cancel", "sel btn-quiet", () => { botsUi.confirmDelete = false; renderBotHead(); }));
    } else {
      actions.appendChild(btn("Delete bot", "sel btn-quiet", () => { botsUi.confirmDelete = true; renderBotHead(); }));
    }
  }

  const policy = el("div", { className: "nr-seg", attrs: { role: "group", "aria-label": "Approval policy" } }, ["strict", "balanced", "auto"].map((p) => {
    const b = el("button", { type: "button", className: "sel", text: p, attrs: { "aria-pressed": String(bot.approval_policy === p) } });
    b.addEventListener("click", async () => {
      if (bot.approval_policy === p) return;
      try { await apiRequest(`/v1/bots/${enc(bot.id)}`, { method: "PATCH", body: { approval_policy: p } }); showToast(`@${bot.name} approval policy is now ${p}`); await refreshBotsView(); }
      catch (err) { showToast(err.message, "error"); }
    });
    return b;
  }));
  const cell = (k, ...kids) => el("div", { className: "ib-cell" }, [el("div", { className: "ib-label mono", text: k }), ...kids]);
  const val = (t, dim) => el("div", { className: `mono small${dim ? " faint" : ""}`, text: t });
  const fallbacks = bot.fallback_models || [];

  host.replaceChildren(
    el("div", { className: "bot-id" }, [
      el("span", { className: "avatar lg", attrs: { "aria-hidden": "true" }, text: botInitial(bot.name) }),
      el("div", { className: "bot-title" }, [
        el("div", { className: "l1" }, [el("h2", { className: "bot-name", text: `@${bot.name}` }), el("span", { className: "muted", text: roleText(bot.role) }), el("span", { className: "bot-status" }, [el("span", { className: statusDot(status), attrs: { "aria-hidden": "true" } }), status])]),
        el("div", { className: "bot-rooms" }, ms.length ? ms.map((m) => el("span", { className: "bot-room" }, [
          el("span", { className: "mono muted", text: roomLabel(m.room.id) || `#${m.room.name}` }),
          overrides.includes(m) ? el("span", { className: "faint-tag", text: `room override: ${m.role}` }) : null,
        ])) : [el("span", { text: "Not a member of any room" })]),
      ]),
      actions,
    ]),
    el("div", { className: "ib-grid" }, [
      cell("model", val(bot.model)),
      cell("fast_model", val(bot.fast_model || "not set", !bot.fast_model)),
      cell("fallback_models", val(fallbacks.length ? fallbacks.join(", ") : "none", !fallbacks.length)),
      cell("engine", val(bot.engine === "acp" ? `acp · harness ${bot.acp_harness || "opencode"}` : bot.engine || "native")),
      cell("toolset", val(bot.toolset)),
      cell("approval_policy", policy),
      cell("workspace_path", val(bot.workspace_path || "not set", !bot.workspace_path)),
    ]),
    el("div", { className: "bot-tools" }, [
      el("div", { className: "ib-label", text: `Tools in ${bot.toolset} · ${tools.length}` }),
      el("p", { className: "mono", text: tools.join(", ") }),
      ...overrides.map((m) => el("div", { className: "faint small" }, [`In ${roomLabel(m.room.id) || `#${m.room.name}`} the room role "${m.role}" applies. Toolset and model are the bot's own.`])),
    ]),
  );
}

async function ensureBotProfile(bot) {
  if (botsUi.profile && botsUi.profile.botId === bot.id) return botsUi.profile;
  const prof = await apiRequest(`/v1/bots/${enc(bot.id)}/profile`);
  botsUi.profile = { botId: bot.id, soul: prof.soul || "", memory: prof.memory || "", saved: { soul: prof.soul || "", memory: prof.memory || "" }, msg: {} };
  return botsUi.profile;
}

async function renderBotPanel() {
  const host = document.getElementById("bot-panel");
  const bot = selectedBot();
  if (!host || !bot) return;
  const tab = botsUi.tab;
  const stale = () => !document.getElementById("bot-panel") || selectedBot() !== bot || botsUi.tab !== tab;
  try {
    if (tab === "soul" || tab === "memory") {
      const prof = await ensureBotProfile(bot);
      if (stale()) return;
      host.replaceChildren(...profileEditorNodes(bot, prof, tab));
    } else if (tab === "skills") {
      host.replaceChildren(el("div", { className: "empty", text: "Loading skills…" }));
      await loadBotSkills();
    } else if (tab === "recall") {
      host.replaceChildren(...recallNodes(bot));
    } else {
      host.replaceChildren(el("div", { className: "empty", text: "Loading usage…" }));
      if (!botsUi.usage || botsUi.usage.botId !== bot.id) botsUi.usage = { botId: bot.id, stats: await apiRequest(`/v1/stats?bot_id=${enc(bot.id)}`) };
      if (stale()) return;
      host.replaceChildren(...usageNodes(bot, botsUi.usage.stats));
    }
  } catch (err) {
    if (!stale()) host.replaceChildren(el("div", { className: "note", text: err.message }));
  }
}

// SOUL.md / MEMORY.md: PUT /v1/bots/:id/profile with only the file being edited.
function profileEditorNodes(bot, prof, kind) {
  const file = kind === "soul" ? "SOUL.md" : "MEMORY.md";
  const blurb = kind === "soul" ? "persona and standing instructions" : "what the bot keeps across threads";
  const ta = el("textarea", { className: "field code", value: prof[kind], attrs: { rows: 14, "aria-label": file } });
  const status = el("span", { className: "note", attrs: { role: "status" }, text: prof.msg[kind] || "" });
  const paintDirty = () => { if (ta.value !== prof.saved[kind]) status.textContent = "Unsaved changes"; else status.textContent = prof.msg[kind] || ""; };
  ta.addEventListener("input", () => { prof[kind] = ta.value; paintDirty(); });
  const save = btn("Save", "btn-primary", async () => {
    save.disabled = true;
    try {
      const res = await apiRequest(`/v1/bots/${enc(bot.id)}/profile`, { method: "PUT", body: { [kind]: ta.value } });
      if (res[kind] !== undefined) ta.value = res[kind];
      prof[kind] = ta.value; prof.saved[kind] = ta.value;
      prof.msg[kind] = res.redacted ? "Saved (secrets redacted)" : "Saved";
      status.textContent = prof.msg[kind];
      showToast(`${file} saved`);
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
    save.disabled = false;
  });
  return [
    el("label", { className: "ib-label", text: `${file} · ${blurb}`, attrs: { for: "bot-ta" } }),
    Object.assign(ta, { id: "bot-ta" }),
    el("div", { className: "toolbar" }, [save, status]),
    el("div", { className: "note faint small", text: "Writes are always scanned for secrets and prompt injection: secrets are redacted before saving, unsafe content is rejected." }),
  ];
}

async function loadBotSkills() {
  const bot = selectedBot();
  const host = document.getElementById("bot-panel");
  if (!host || !bot || botsUi.tab !== "skills") return;
  const res = await apiRequest(`/v1/bots/${enc(bot.id)}/skills`);
  if (!document.getElementById("bot-panel") || selectedBot() !== bot || botsUi.tab !== "skills") return;
  const skills = res.skills || [];
  const why = !bot.fast_model ? " This bot has no fast_model, so nothing is distilled." : bot.learning_enabled === false ? " Learning is off for this bot." : "";
  const kids = [el("p", { className: "note faint small", text: `Distilled automatically after a turn with 4+ tool calls, by the bot's fast_model. Skills are not created or edited here, only archived.${why}` })];
  if (!skills.length) kids.push(el("div", { className: "empty", text: "No distilled skills yet for this bot." }));
  for (const sk of skills) {
    const slug = skillSlugFromSummary(sk);
    kids.push(el("div", { className: "row-card" }, [
      el("div", { className: "grow" }, [
        el("div", { className: "mono t", text: sk.name }),
        sk.description ? el("div", { className: "muted d", text: sk.description }) : null,
        el("div", { className: "faint small mono", text: sk.path }),
      ]),
      btn("Archive", "sel btn-quiet", () => swallow(archiveSkill(bot.id, slug))),
    ]));
  }
  host.replaceChildren(...kids);
}

async function archiveSkill(botId, slug) {
  try {
    await apiRequest(`/v1/bots/${enc(botId)}/skills/${enc(slug)}/archive`, { method: "POST" });
    showToast(`Archived skill '${slug}'`);
    await loadBotSkills();
  } catch (err) { showToast(err.message, "error"); }
}

// Recall: GET /v1/bots/:id/recall?q=  (FTS5 over the bot's messages).
function recallNodes(bot) {
  const input = el("input", { type: "text", className: "recall-q", value: botsUi.recallQ, attrs: { placeholder: "Search this bot's history", "aria-label": "Search this bot's history", autocomplete: "off" } });
  const results = el("div", { className: "stack", id: "recall-results", attrs: { "aria-live": "polite" } });
  const run = async () => {
    const q = input.value.trim();
    botsUi.recallQ = input.value;
    if (!q) { botsUi.recall = null; paintRecall(results); return; }
    try {
      const res = await apiRequest(`/v1/bots/${enc(bot.id)}/recall?q=${enc(q)}&limit=20`);
      if (selectedBot() !== bot || input.value.trim() !== q) return;
      botsUi.recall = { q, hits: res.hits || [] };
    } catch (err) { botsUi.recall = { q, error: err.message, hits: [] }; }
    paintRecall(results);
  };
  input.addEventListener("input", () => { clearTimeout(botsUi.recallTimer); botsUi.recallTimer = setTimeout(() => swallow(run()), 250); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(botsUi.recallTimer); swallow(run()); } });
  paintRecall(results);
  return [el("label", { className: "ib-label", text: `Recall · full-text search over @${bot.name}'s messages` }), input, results];
}

function paintRecall(host) {
  const r = botsUi.recall;
  if (!r) { host.replaceChildren(el("div", { className: "empty", text: "Type to search what this bot has said and heard." })); return; }
  if (r.error) { host.replaceChildren(el("div", { className: "note", text: r.error })); return; }
  if (!r.hits.length) { host.replaceChildren(el("div", { className: "empty", text: "No matching messages." })); return; }
  host.replaceChildren(...r.hits.map((h) => {
    const m = h.message || {};
    const where = [m.room_id ? roomLabel(m.room_id) || "room" : m.thread_id ? `thread ${shortId(m.thread_id)}` : "", m.sender_type === "user" ? "user" : m.role, fmtAgo(m.created_at)].filter(Boolean).join(" · ");
    return el("div", { className: "row-card col" }, [el("div", { className: "faint small mono", text: where }), el("div", { className: "muted d", text: truncate(m.content, 400) })]);
  }));
}

function usageNodes(bot, s) {
  const m = (k, v) => el("div", { className: "su-m" }, [el("span", { className: "k", text: k }), el("span", { className: "v", text: String(v) })]);
  return [
    el("div", { className: "ib-label", text: `GET /v1/stats?bot_id=${bot.name} · all-time totals for this bot` }),
    el("div", { className: "su-metrics" }, [
      m("estimated_usd", fmtUsd(s.estimated_usd)), m("cache_hit_pct", `${Number(s.cache_hit_pct || 0).toFixed(1)}%`),
      m("input_tokens", fmtCount(s.input_tokens)), m("output_tokens", fmtCount(s.output_tokens)),
      m("cache_read_tokens", fmtCount(s.cache_read_tokens)), m("cache_write_tokens", fmtCount(s.cache_write_tokens)),
      m("message_count", s.message_count ?? 0),
    ]),
  ];
}

// ============================================================ Blackboard
const bbUi = { dirty: false, newOpen: false, open: "" };

async function viewBlackboard() {
  setHead("Blackboard", { ruled: true });
  const head = $("main-head");
  const chips = el("div", { className: "chips", id: "bb-groups", attrs: { role: "group", "aria-label": "Group" } });
  head.append(chips, el("span", { className: "sub", text: "Shared by every room in the group" }));
  const paintChips = () => chips.replaceChildren(...state.groups.map((g) => el("button", { type: "button", className: "sel chip", text: g.name, attrs: { "aria-pressed": String(g.id === state.selectedGroupId) }, onClick: () => {
    if (g.id === state.selectedGroupId) return;
    state.selectedGroupId = g.id; state.selectedBbDoc = null; bbUi.dirty = false; bbUi.newOpen = false;
    paintChips(); swallow(loadBlackboardDocs());
  } })));
  paintChips();
  const scroll = $("main-scroll");
  scroll.className = "pane main-scroll flush";
  scroll.replaceChildren(el("div", { className: "inbox", id: "bb-body" }, [
    paneBar("Docs"),
    el("section", { className: "inbox-list", attrs: { "aria-label": "Documents" } }, [
      el("div", { className: "bb-list-head" }, [el("span", { id: "bb-list-title", text: "Docs" }), el("span", { className: "spacer" }), btn("+ Doc", "sel btn-sm", () => { bbUi.newOpen = !bbUi.newOpen; paintBbNew(); })]),
      el("div", { id: "bb-new" }),
      el("div", { className: "inbox-rows pane", id: "bb-docs", attrs: { role: "listbox", "aria-label": "Documents" } }),
    ]),
    el("section", { className: "inbox-detail pane", attrs: { "aria-label": "Document" } }, [
      el("div", { className: "ib-inner", id: "bb-editor" }),
    ]),
  ]));
  paintBbNew();
  await loadBlackboardDocs();
}

function paintBbNew() {
  const host = document.getElementById("bb-new");
  if (!host) return;
  if (!bbUi.newOpen) { host.replaceChildren(); return; }
  const input = el("input", { type: "text", className: "mono", attrs: { placeholder: "NEW_DOC.md", "aria-label": "New document name" } });
  const form = el("form", { className: "bb-new-form" }, [input, el("button", { type: "submit", className: "btn btn-sm btn-primary", text: "Create" })]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!state.selectedGroupId || !name) return;
    try {
      await apiRequest(`/v1/groups/${enc(state.selectedGroupId)}/blackboard/${enc(name)}`, { method: "PUT", body: { content: `# ${name}\n\n`, actor: "user" } });
      state.selectedBbDoc = name; bbUi.newOpen = false; bbUi.dirty = false;
      paintBbNew();
      await loadBlackboardDocs();
      showToast(`Created ${name}`);
    } catch (err) { showToast(err.message, "error"); }
  });
  host.replaceChildren(form);
  input.focus();
}

async function loadBlackboardDocs(opts = {}) {
  const list = document.getElementById("bb-docs");
  const editor = document.getElementById("bb-editor");
  if (!list) return;
  const gid = state.selectedGroupId;
  const grp = gid ? getGroupById(gid) : null;
  const title = document.getElementById("bb-list-title");
  if (title) title.textContent = grp ? `Docs · ${grp.name}` : "Docs";
  if (!gid) { list.replaceChildren(); editor.replaceChildren(el("div", { className: "empty", text: "Create or spawn a group first." })); return; }
  const res = await apiRequest(`/v1/groups/${enc(gid)}/blackboard`);
  if (gid !== state.selectedGroupId || !document.getElementById("bb-docs")) return;
  const docs = res.docs || [];
  if (!docs.some((d) => d.name === state.selectedBbDoc)) { state.selectedBbDoc = docs.length ? docs[0].name : null; bbUi.dirty = false; }
  list.replaceChildren(...docs.map((d) => {
    const b = el("button", { type: "button", className: "sel inbox-row", attrs: { role: "option", "aria-current": d.name === state.selectedBbDoc ? "true" : "false" } }, [
      el("span", { className: "r1" }, [el("span", { className: "mono t", text: d.name }), d.locked ? el("span", { className: "tag", text: "Locked" }) : null]),
      el("span", { className: "src", text: `v${d.version || 1}${d.updated_by ? ` · ${d.updated_by}` : ""}` }),
    ]);
    b.addEventListener("click", () => {
      if (d.name === state.selectedBbDoc) { openDetail(document.getElementById("bb-body")); return; }
      if (bbUi.dirty && !window.confirm("Discard unsaved changes to this document?")) return;
      state.selectedBbDoc = d.name; bbUi.dirty = false;
      for (const x of list.children) x.setAttribute("aria-current", x === b ? "true" : "false");
      swallow(showBlackboardDoc(gid, d.name));
      openDetail(document.getElementById("bb-body"));
    });
    return b;
  }));
  if (!state.selectedBbDoc) { editor.replaceChildren(el("div", { className: "empty", text: "No documents in this group yet. Use + Doc to add one." })); return; }
  // A change made elsewhere never overwrites text being edited here.
  if (opts.fromEvent && bbUi.dirty && bbUi.open === `${gid}/${state.selectedBbDoc}`) {
    const st = document.getElementById("bb-status");
    if (st) st.textContent = "Changed elsewhere. Saving overwrites it.";
    return;
  }
  await showBlackboardDoc(gid, state.selectedBbDoc);
}

async function showBlackboardDoc(gid, name, keepText) {
  const editor = document.getElementById("bb-editor");
  if (!editor) return;
  const doc = await apiRequest(`/v1/groups/${enc(gid)}/blackboard/${enc(name)}`);
  if (gid !== state.selectedGroupId || name !== state.selectedBbDoc || !document.getElementById("bb-editor")) return;
  bbUi.open = `${gid}/${name}`;
  const ta = el("textarea", { className: "field code", value: keepText !== undefined ? keepText : doc.content || "", attrs: { rows: 20, "aria-label": `${doc.name} content` } });
  const status = el("span", { className: "note", id: "bb-status", attrs: { role: "status" } });
  const paint = () => { bbUi.dirty = ta.value !== (doc.content || ""); status.textContent = bbUi.dirty ? "Unsaved changes" : ""; };
  paint();
  ta.addEventListener("input", paint);
  const base = `/v1/groups/${enc(gid)}/blackboard/${enc(name)}`;
  const save = btn("Save", "btn-primary", async () => {
    save.disabled = true;
    try {
      const res = await apiRequest(base, { method: "PUT", body: { content: ta.value, actor: "user" } });
      bbUi.dirty = false;
      showToast(`Saved ${doc.name} (v${(res.doc && res.doc.version) || "?"})`);
      await loadBlackboardDocs();
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
    save.disabled = false;
  });
  const lock = btn(doc.locked ? "Unlock" : "Lock", "sel", async () => {
    try {
      await apiRequest(`${base}/lock`, { method: "POST", body: { locked: !doc.locked, actor: "user" } });
      const keep = bbUi.dirty ? ta.value : undefined;
      const prevDirty = bbUi.dirty;
      await loadBlackboardDocsKeep(gid, name, keep, prevDirty);
    } catch (err) { showToast(err.message, "error"); }
  });
  editor.replaceChildren(
    el("div", { className: "bb-head" }, [
      el("h2", { className: "bb-name mono", text: doc.name }),
      doc.locked ? el("span", { className: "tag", text: "Locked" }) : null,
      el("span", { className: "faint mono small", text: `v${doc.version || 1} · updated_by ${doc.updated_by || "unknown"}${doc.updated_at ? ` · ${fmtAgo(doc.updated_at)}` : ""}` }),
      el("span", { className: "head-actions" }, [lock, save]),
    ]),
    doc.locked ? el("p", { className: "note", text: "Read-only for bots; you can edit. Bots that try to write get \"locked (human-writable only)\"." }) : null,
    ta, status,
  );
}

// Refreshes the list after a lock change and re-shows the doc, keeping unsaved text.
async function loadBlackboardDocsKeep(gid, name, keepText, wasDirty) {
  await loadBlackboardDocs({ fromEvent: false });
  if (wasDirty && keepText !== undefined) {
    const ta = document.querySelector("#bb-editor textarea");
    if (ta) { ta.value = keepText; ta.dispatchEvent(new Event("input")); }
  }
}

// ============================================================ Standup
// GET /v1/standup (all groups) or /v1/groups/:id/standup. Route arg preselects a group.
async function viewStandup() {
  const arg = state.route.arg;
  const sel = el("select", { className: "sel-input", attrs: { "aria-label": "Standup scope" } }, [el("option", { value: "", text: "All groups" }), ...state.groups.map((g) => el("option", { value: g.id, text: g.name }))]);
  if (arg && getGroupById(arg)) sel.value = arg;
  sel.addEventListener("change", () => swallow(loadStandup(sel.value)));
  setHead("Standup", { actions: [sel, btn("Refresh", "sel btn-quiet", () => swallow(loadStandup(sel.value)))] });
  mountView(true).id = "standup-body";
  await loadStandup(sel.value);
}

// The report's markdown is "## Section" headings, "- " bullets and "  - " sub-bullets.
function standupSummary(md) {
  const root = el("div", { className: "su-summary" });
  let list = null;
  for (const raw of String(md || "").split("\n")) {
    if (!raw.trim() || /^#\s/.test(raw)) continue;
    const h = /^##\s+(.*)$/.exec(raw);
    if (h) { root.appendChild(el("h3", { text: h[1] })); list = el("ul"); root.appendChild(list); continue; }
    const li = /^(\s*)-\s+(.*)$/.exec(raw);
    if (li && list) list.appendChild(el("li", { className: li[1].length >= 2 ? "sub" : "", text: li[2] }));
  }
  return root;
}

async function loadStandup(groupId) {
  const rep = await apiRequest(groupId ? `/v1/groups/${encodeURIComponent(groupId)}/standup` : "/v1/standup");
  const v = document.getElementById("standup-body");
  if (!v) return;
  const metrics = [
    ["group_name", rep.group_name || "all groups"],
    ["tasks_done", rep.tasks_done ?? 0], ["tasks_in_progress", rep.tasks_in_progress ?? 0], ["tasks_blocked", rep.tasks_blocked ?? 0],
    ["pending_approvals", rep.pending_approvals ?? 0], ["pending_drafts", rep.pending_drafts ?? 0],
    ["total_tokens", fmtCount(rep.total_tokens)], ["cache_hit_pct", `${Number(rep.cache_hit_pct || 0).toFixed(0)}%`], ["estimated_usd", fmtUsd(rep.estimated_usd)],
  ];
  v.replaceChildren(el("section", { className: "su-card", attrs: { "aria-label": "Standup" } }, [
    el("div", { className: "su-head" }, [
      el("h2", { text: `Standup · ${rep.group_name || "all groups"}` }),
      el("span", { className: "faint small" }, ["On demand: ", el("span", { className: "mono", text: groupId ? "GET /v1/groups/:id/standup" : "GET /v1/standup" })]),
    ]),
    el("div", { className: "su-metrics" }, metrics.map(([k, val]) => el("div", { className: "su-m" }, [el("span", { className: "k", text: k }), el("span", { className: "v", text: String(val) })]))),
    standupSummary(rep.markdown),
  ]));
}

// ============================================================ Telemetry
// GET /v1/stats (+ ?bot_id=) for totals and the per-bot table. Group budgets compare
// GET /v1/groups/:id/standup spend with the group's budget_usd_limit / budget_token_limit.
function usageBar(pct, label) {
  const p = Math.max(0, Math.min(100, pct));
  return el("div", { className: "meter", attrs: { role: "img", "aria-label": label } }, [el("div", { className: `fill${p >= 90 ? " hot" : ""}`, attrs: { style: `width:${p}%` } })]);
}

async function viewTelemetry() {
  setHead("Telemetry", { actions: [el("span", { className: "faint small" }, ["Source: ", el("span", { className: "mono", text: "GET /v1/stats" }), ", totals over all messages"]), btn("Refresh", "sel btn-quiet", () => swallow(renderRoute(true)))] });
  const v = mountView();
  const [s, per, standups] = await Promise.all([
    apiRequest("/v1/stats"),
    Promise.all(state.bots.map((b) => apiRequest(`/v1/stats?bot_id=${enc(b.id)}`).catch(() => null))),
    Promise.all(state.groups.map((g) => apiRequest(`/v1/groups/${enc(g.id)}/standup`).catch(() => null))),
  ]);
  state.stats = s;
  const tile = (k, big, sub) => el("div", { className: "stat" }, [el("span", { className: "k", text: k }), el("span", { className: "v", text: big }), el("span", { className: "s", text: sub })]);
  const total = (s.input_tokens || 0) + (s.output_tokens || 0) + (s.cache_read_tokens || 0) + (s.cache_write_tokens || 0);
  v.appendChild(el("section", { className: "stats-grid", attrs: { "aria-label": "Summary" } }, [
    tile("Estimated cost", fmtUsd(s.estimated_usd), "estimated_usd"),
    tile("Tokens", fmtCount(total), `${fmtCount(s.input_tokens)} input · ${fmtCount(s.output_tokens)} output · ${fmtCount((s.cache_read_tokens || 0) + (s.cache_write_tokens || 0))} cached`),
    tile("Cache hit", `${Number(s.cache_hit_pct || 0).toFixed(0)}%`, `${fmtCount(s.cache_read_tokens)} read · ${fmtCount(s.cache_write_tokens)} written`),
    tile("Messages", String(s.message_count ?? 0), "message_count"),
  ]));
  v.appendChild(el("div", { className: "note faint small", text: "Cache hit = cache read / (input + cache read + cache write). Cost is the provider-reported estimate, so it is $0.00 for providers that report none. All-time totals across every bot." }));

  // Group budgets: only groups with a limit get a bar; the rest show spend alone.
  const rows = state.groups.map((g, i) => ({ g, st: standups[i] })).filter((r) => r.st);
  if (rows.length) {
    const budgetRow = (r) => {
      const usd = Number(r.st.estimated_usd || 0), tok = Number(r.st.total_tokens || 0);
      const lu = r.g.budget_usd_limit, lt = r.g.budget_token_limit;
      const parts = [el("div", { className: "bud-head" }, [
        el("span", { text: r.g.name }),
        el("span", { className: "faint small", text: "group" }),
        el("span", { className: "spacer" }),
        el("span", { className: "num", text: lu != null ? `${fmtUsd(usd)} of ${fmtUsd(lu)}` : `${fmtUsd(usd)} · no USD limit` }),
      ])];
      if (lu != null && lu > 0) parts.push(usageBar((usd / lu) * 100, `${Math.round((usd / lu) * 100)} percent of the ${r.g.name} USD budget used`));
      if (lt != null && lt > 0) {
        parts.push(el("div", { className: "bud-head" }, [el("span", { className: "faint small", text: "tokens" }), el("span", { className: "spacer" }), el("span", { className: "num", text: `${fmtCount(tok)} of ${fmtCount(lt)}` })]));
        parts.push(usageBar((tok / lt) * 100, `${Math.round((tok / lt) * 100)} percent of the ${r.g.name} token budget used`));
      }
      return el("div", { className: "bud" }, parts);
    };
    v.appendChild(el("section", { className: "stack tel-budgets" }, [
      el("h2", { className: "section-title", text: "Budgets" }),
      ...rows.map(budgetRow),
      el("div", { className: "note faint small" }, ["Hard stop only: a room over its group or room budget is paused and emits ", el("span", { className: "mono", text: "budget_exceeded" }), ". Limits are set when a group or room is created."]),
      el("div", { className: "tel-breakers" }, [
        el("h3", { className: "section-title", text: "Circuit breakers" }),
        el("div", { className: "kv" }, [el("span", { text: "Hop budget " }), el("span", { className: "faint small mono", text: "hop_budget_exceeded" }), el("span", { className: "spacer" }), el("span", { className: "mono small", text: "max_hops per room (default 12)" })]),
        el("div", { className: "kv" }, [el("span", { text: "Ping-pong " }), el("span", { className: "faint small mono", text: "ping_pong_paused" }), el("span", { className: "spacer" }), el("span", { className: "mono small", text: "3 no-progress bounces" })]),
      ]),
    ]));
  }

  const botRows = state.bots.map((b, i) => ({ b, s: per[i] })).filter((r) => r.s);
  if (botRows.length) {
    const td = (t, cls) => el("td", { className: cls || "", text: t });
    const th = (t, cls) => el("th", { className: cls || "", text: t, attrs: { scope: "col" } });
    v.appendChild(el("section", { className: "stack" }, [
      el("div", { className: "toolbar" }, [el("h2", { className: "section-title", text: "By bot" }), el("span", { className: "faint small mono", text: "GET /v1/stats?bot_id=" })]),
      el("div", { className: "tbl-wrap" }, [el("table", { className: "tbl" }, [
        el("thead", {}, [el("tr", {}, [th("Bot"), th("Engine · model"), th("Provider"), th("Tokens", "num"), th("Cache", "num"), th("Cost", "num"), th("Msgs", "num")])]),
        el("tbody", {}, botRows.map((r) => {
          const u = r.s, all = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_tokens || 0) + (u.cache_write_tokens || 0);
          const prov = r.b.provider_id || String(r.b.model || "").split("/")[0] || "";
          return el("tr", {}, [td(`@${r.b.name}`), td(memberEngine(r.b), "mono dim"), td(prov, "mono dim"), td(fmtCount(all), "num"), td(`${Number(u.cache_hit_pct || 0).toFixed(0)}%`, "num"), td(fmtUsd(u.estimated_usd), "num"), td(String(u.message_count ?? 0), "num")]);
        })),
      ])]),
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

function openDialog({ title, sub, body, onClose, narrow = true, nav = null, wide = false, footer = null, onBack = null, autofocus = true }) {
  // Re-opening while a dialog is up (settings section switch) keeps the original opener as the return target.
  if (!$("modal-root").firstChild) modalReturnFocus = document.activeElement;
  const close = () => { closeModalsSilently(); if (onClose) onClose(); };
  const closeBtn = el("button", { type: "button", className: "sel icon-btn", attrs: { "aria-label": "Close" }, title: "Close", onClick: close }, [icon("close")]);
  const backBtn = onBack ? el("button", { type: "button", className: "sel icon-btn dialog-back", attrs: { "aria-label": "Back" }, title: "Back", onClick: onBack }, [icon("back", 20)]) : null;
  const head = el("header", { className: "dialog-head" }, [backBtn, el("div", {}, [el("h2", { id: "dlg-title", text: title }), sub ? el("p", { text: sub }) : null]), closeBtn]);
  const bodyEl = el("div", { className: "dialog-body" }, [body]);
  const dialog = el("div", { className: `dialog${narrow && !wide ? " narrow" : ""}${wide ? " wide" : ""}`, attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "dlg-title" } });
  if (nav) dialog.append(nav, el("div", { className: "dialog-col" }, [head, bodyEl]));
  else dialog.append(head, bodyEl);
  if (footer) dialog.appendChild(footer);
  const scrim = el("div", { className: "scrim" }, [dialog]);
  scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) close(); });
  $("modal-root").replaceChildren(scrim);
  const first = autofocus ? dialog.querySelector(".dialog-body input, .dialog-body select, .dialog-body textarea, .dialog-body button") : null;
  if (first) first.focus();
  else { dialog.tabIndex = -1; dialog.focus(); }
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

// New room / spawn-from-blueprint dialog (NewRoom mockup).
// Blank room: POST /v1/groups (optional) -> POST /v1/rooms -> POST /v1/rooms/:id/members per member (role).
// Blueprint: POST /v1/groups/spawn {name, blueprint, repo_path}.
function openNewRoomDialog(initialMode = "blank") {
  const f = {
    mode: initialMode, group: state.selectedGroupId || "", gname: "", grepo: "", roomName: "", purpose: "",
    members: [], lead: "", hops: "12", budget: "", bp: BLUEPRINTS[0].key, bgname: "", bgrepo: "",
    roleOpen: "", addOpen: false, addQ: "", docs: [],
  };
  const body = el("div", { className: "nr" });
  const summary = el("div", { className: "nr-summary" });
  const createBtn = el("button", { type: "button", className: "btn btn-primary" });
  const bpDef = () => BLUEPRINTS.find((b) => b.key === f.bp);
  const uniqueBots = (b) => new Set(b.rooms.flatMap((r) => r.members.map((m) => m[0]))).size;
  const groupLabel = () => (f.group === "__new" ? f.gname.trim() || "new group" : f.group ? (getGroupById(f.group) || {}).name || "group" : "no group");
  const canCreate = () => (f.mode === "bp" ? !!f.bgname.trim() : !!f.roomName.trim() && f.members.length > 0 && (f.group !== "__new" || !!f.gname.trim()));
  const paintFoot = () => {
    if (f.mode === "bp") {
      const b = bpDef();
      summary.textContent = `${b.rooms.length} rooms · ${uniqueBots(b)} bots in ${f.bgname.trim() || "new group"}`;
      createBtn.textContent = "Spawn group";
    } else {
      const lead = f.lead && getBotById(f.lead);
      summary.textContent = `#${f.roomName.trim() || "room"} in ${groupLabel()} · ${f.members.length} ${f.members.length === 1 ? "bot" : "bots"}${lead ? ` · lead @${lead.name}` : ""}`;
      createBtn.textContent = "Create room";
    }
    createBtn.disabled = !canCreate();
  };
  let repaintPreview = null;
  const section = (title) => el("h3", { className: "nr-h", text: title });
  const textField = (label, key, opts = {}) => {
    const input = el("input", { type: "text", value: f[key], className: opts.mono ? "mono" : "", attrs: { placeholder: opts.placeholder || "", "aria-label": label } });
    input.addEventListener("input", () => { f[key] = opts.transform ? opts.transform(input.value) : input.value; if (opts.transform && input.value !== f[key]) input.value = f[key]; paintFoot(); if (opts.rerender && repaintPreview) repaintPreview(); });
    return el("div", { className: "field-row grow" }, [el("label", { text: label }), opts.prefix ? el("div", { className: "prefixed" }, [el("span", { className: "mono faint", text: opts.prefix }), input]) : input]);
  };
  const seg = (items, cur, pick, aria) => el("div", { className: "nr-seg", attrs: { role: "group", "aria-label": aria } }, items.map(([key, label, mono]) => {
    const b = el("button", { type: "button", className: `sel${mono ? " mono" : ""}`, text: label, attrs: { "aria-pressed": String(cur === key) } });
    b.addEventListener("click", () => pick(key));
    return b;
  }));
  const loadDocs = async () => {
    f.docs = [];
    if (f.group && f.group !== "__new") {
      try { f.docs = (await apiRequest(`/v1/groups/${encodeURIComponent(f.group)}/blackboard`)).docs || []; } catch { /* optional */ }
    }
    render();
  };
  const closeMenus = () => { if (f.roleOpen || f.addOpen) { f.roleOpen = ""; f.addOpen = false; render(); } };

  const memberRow = (m) => {
    const bot = getBotById(m.botId);
    const roleIn = el("input", { type: "text", className: "nr-role-input", value: m.role, attrs: { placeholder: "role (free text, optional)", "aria-label": `Role of @${bot.name}`, maxlength: 200, autocomplete: "off" } });
    roleIn.addEventListener("input", () => { m.role = roleIn.value; });
    roleIn.addEventListener("click", (e) => e.stopPropagation());
    const wrap = el("div", { className: "nr-pop-wrap" }, [roleIn]);
    const rm = iconButton("close", `Remove @${bot.name}`, () => { f.members = f.members.filter((x) => x !== m); if (f.lead === m.botId) f.lead = (f.members[0] || {}).botId || ""; render(); }, "dim");
    return el("div", { className: "nr-member" }, [
      el("span", { className: "avatar", attrs: { "aria-hidden": "true" }, text: botInitial(bot.name) }),
      el("span", { className: "nm", text: `@${bot.name}` }), wrap,
      el("span", { className: "eng", text: memberEngine(bot) }), rm,
    ]);
  };

  const blankBody = () => {
    const groupItems = [...state.groups.map((g) => [g.id, g.name, true]), ["", "No group"], ["__new", "New group…"]];
    const kids = [
      section("Basics"),
      el("div", { className: "field-row" }, [el("label", { text: "Group" }), seg(groupItems, f.group, (k) => { f.group = k; loadDocs(); }, "Group")]),
    ];
    if (f.group === "__new") kids.push(el("div", { className: "nr-two" }, [textField("Group name", "gname", { placeholder: "e.g. billing" }), textField("Repo path", "grepo", { placeholder: "~/code/billing", mono: true })]));
    kids.push(
      textField("Room name", "roomName", { placeholder: "billing-webhooks", mono: true, prefix: "#", transform: (v) => v.replace(/\s+/g, "-").toLowerCase() }),
      textField("Purpose", "purpose", { placeholder: "One line on what this room is for" }),
      section("Members"),
    );
    const list = el("div", { className: "nr-members" }, f.members.length ? f.members.map(memberRow) : [el("div", { className: "empty", text: "No bots yet. Add at least one." })]);
    kids.push(list);
    // Add bot popover
    const avail = state.bots.filter((b) => !f.members.some((m) => m.botId === b.id) && (!f.addQ || b.name.toLowerCase().includes(f.addQ.toLowerCase())));
    const addBtn = el("button", { type: "button", className: "sel nr-add", attrs: { "aria-haspopup": "listbox", "aria-expanded": String(f.addOpen) } }, [icon("plus", 14), "Add bot"]);
    addBtn.addEventListener("click", (e) => { e.stopPropagation(); f.addOpen = !f.addOpen; f.addQ = ""; f.roleOpen = ""; render(); });
    const addWrap = el("div", { className: "nr-pop-wrap" }, [addBtn]);
    if (f.addOpen) {
      const q = el("input", { type: "text", value: f.addQ, attrs: { placeholder: "Search bots", "aria-label": "Search bots" } });
      const listbox = el("div", { className: "nr-addlist", attrs: { role: "listbox", "aria-label": "Existing bots" } });
      const paintList = () => {
        const items = state.bots.filter((b) => !f.members.some((m) => m.botId === b.id) && (!q.value || b.name.toLowerCase().includes(q.value.toLowerCase())));
        listbox.replaceChildren(...(items.length ? items.map((b) => {
          const o = el("button", { type: "button", className: "sel opt plain", attrs: { role: "option" } }, [el("span", { text: `@${b.name}` }), el("span", { className: "eng", text: memberEngine(b) })]);
          o.addEventListener("click", (e) => { e.stopPropagation(); f.members.push({ botId: b.id, role: b.role }); if (!f.lead) f.lead = b.id; f.addOpen = false; render(); });
          return o;
        }) : [el("div", { className: "note", text: "No bots to add." })]));
      };
      q.addEventListener("input", paintList);
      q.addEventListener("click", (e) => e.stopPropagation());
      paintList();
      addWrap.appendChild(el("div", { className: "popover down add-pop" }, [q, listbox]));
      setTimeout(() => q.focus(), 0);
    }
    void avail;
    kids.push(el("div", { className: "nr-addrow" }, [addWrap, el("span", { className: "faint small", text: "New members join with the bot's own role unless you pick another." })]));
    if (f.members.length) {
      kids.push(el("div", { className: "nr-lead" }, [
        el("span", { className: "muted", text: "Lead" }),
        seg([["", "None"], ...f.members.map((m) => [m.botId, `@${getBotById(m.botId).name}`])], f.lead, (k) => { f.lead = k; render(); }, "Lead"),
        el("span", { className: "faint small", text: "The room's lead_bot. Any member can lead." }),
      ]));
    }
    kids.push(
      section("Limits"),
      el("div", { className: "nr-two" }, [textField("max_hops", "hops", { placeholder: "12", mono: true }), textField("budget_usd_limit (USD, optional)", "budget", { placeholder: "$3.00", mono: true })]),
      el("div", { className: "faint small", text: "When max_hops is hit the room emits hop_budget_exceeded; repeated no-progress bounces between a pair pause the room." }),
      section("Blackboard"),
      el("div", { className: "note", text: "The blackboard belongs to the group. Every room in it reads the same docs." }),
    );
    if (f.group === "__new") kids.push(el("div", { className: "empty", text: "A new group starts with no documents." }));
    else if (!f.group) kids.push(el("div", { className: "empty", text: "Rooms without a group have no blackboard." }));
    else if (!f.docs.length) kids.push(el("div", { className: "empty", text: "No documents in this group yet." }));
    for (const d of f.docs) kids.push(el("div", { className: "nr-doc" }, [el("span", { className: "mono", text: d.name }), d.locked ? el("span", { className: "tag", text: "locked" }) : null]));
    return kids;
  };

  const bpBody = () => {
    const b = bpDef();
    const cards = BLUEPRINTS.map((x) => {
      const c = el("button", { type: "button", className: "sel nr-bp", attrs: { "aria-pressed": String(x.key === f.bp) } }, [
        el("span", { className: "nr-bp-h" }, [el("span", { className: "nm", text: x.key }), el("span", { className: "faint small", text: `${x.rooms.length} rooms · ${uniqueBots(x)} bots` })]),
        el("span", { className: "mono small faint", text: x.rooms.map((r) => `#${r.name}`).join(" ") }),
        el("span", { className: "mono small faint", text: `blackboard: ${x.docs.map(([n, l]) => `${n}${l ? " (locked)" : ""}`).join(", ")} · max_hops 12` }),
      ]);
      c.addEventListener("click", () => { f.bp = x.key; render(); });
      return c;
    });
    const buildPreview = () => b.rooms.map((r) => el("div", { className: "nr-pv" }, [
      el("div", { className: "mono nm", text: `#${r.name}` }),
      ...r.members.map(([name, role, toolset]) => {
        // Blueprint bots are named "<group>-<bot>"; the coordinator ("chief") is shared and reused.
        const actual = role === "coordinator" ? (getCoordinatorBot() || { name }).name : `${f.bgname.trim() || "<group>"}-${name}`;
        return el("div", { className: "nr-pv-m" }, [
          el("span", { className: "bn", text: `@${actual}` }), el("span", { className: "muted rl", text: role }), el("span", { className: "mono faint ts", text: `toolset ${toolset}` }),
          r.lead === name ? el("span", { className: "faint-tag", text: "lead" }) : null,
          state.bots.some((x) => x.name === actual) ? el("span", { className: "faint-tag", text: "existing bot, reused" }) : null,
        ]);
      }),
    ]));
    const pvBox = el("div", { className: "nr-pvbox" }, buildPreview());
    repaintPreview = () => pvBox.replaceChildren(...buildPreview());
    return [
      section("Blueprint"),
      el("div", { className: "nr-bps", attrs: { role: "group", "aria-label": "Blueprint" } }, cards),
      el("div", { className: "note", text: b.description }),
      section("Group"),
      el("div", { className: "nr-two" }, [textField("Group name", "bgname", { placeholder: "e.g. billing", rerender: true }), textField("Repo path (optional)", "bgrepo", { placeholder: "~/code/billing", mono: true })]),
      section("Will be created"),
      pvBox,
      el("div", { className: "nr-pv" }, [el("div", { className: "mono nm", text: "Blackboard" }), ...b.docs.map(([n, l]) => el("div", { className: "nr-doc" }, [el("span", { className: "mono", text: n }), l ? el("span", { className: "tag", text: "locked" }) : null]))]),
      el("div", { className: "faint small", text: "Bots missing from this install are created with the blueprint's models and roles; existing bots are reused." }),
    ];
  };

  function render() {
    const modes = seg([["blank", "Blank room"], ["bp", "From blueprint"]], f.mode, (k) => { f.mode = k; f.roleOpen = ""; f.addOpen = false; render(); }, "Creation mode");
    modes.classList.add("nr-modes");
    body.replaceChildren(modes, ...(f.mode === "bp" ? bpBody() : blankBody()));
    paintFoot();
  }

  const footer = el("footer", { className: "dialog-foot" }, [summary]);
  const dlg = openDialog({
    title: "New room",
    sub: "Rooms are where bots work on one slice of a group. A blueprint spawns a whole group of rooms and bots.",
    body, wide: true, footer,
  });
  footer.append(btn("Cancel", "sel", dlg.close), createBtn);
  body.addEventListener("click", closeMenus);
  createBtn.addEventListener("click", async () => {
    if (!canCreate()) return;
    createBtn.disabled = true;
    try {
      if (f.mode === "bp") {
        const req = { name: f.bgname.trim(), blueprint: f.bp };
        if (f.bgrepo.trim()) req.repo_path = f.bgrepo.trim();
        const res = await apiRequest("/v1/groups/spawn", { method: "POST", body: req });
        dlg.close();
        if (res.group && res.group.id) state.selectedGroupId = res.group.id;
        await Promise.all([refreshBots(), refreshGroupsAndRooms()]);
        showToast(`Spawned ${req.blueprint} as '${req.name}': ${(res.rooms || []).length} rooms, ${(res.bots_created || []).length} new bots`);
        if (state.route.name === "rooms") await renderRoute(true); else window.location.hash = "#/rooms";
        return;
      }
      const hops = Number.parseInt(f.hops, 10);
      if (!(hops > 0)) throw new Error("max_hops must be a positive integer");
      const budgetRaw = f.budget.replace(/^\s*\$/, "").trim();
      const budget = budgetRaw === "" ? null : Number(budgetRaw);
      if (budget !== null && !(budget >= 0)) throw new Error("budget_usd_limit must be a non-negative number");
      let groupId = f.group || null;
      if (f.group === "__new") {
        const g = await apiRequest("/v1/groups", { method: "POST", body: { name: f.gname.trim(), repo_path: f.grepo.trim() || null } });
        groupId = g.group.id;
      }
      const reqBody = { name: f.roomName.trim(), group_id: groupId, purpose: f.purpose.trim(), lead_bot: f.lead || null, max_hops: hops };
      if (budget !== null) reqBody.budget_usd_limit = budget;
      const res = await apiRequest("/v1/rooms", { method: "POST", body: reqBody });
      const failed = [];
      for (const m of f.members) {
        try { await apiRequest(`/v1/rooms/${encodeURIComponent(res.room.id)}/members`, { method: "POST", body: { bot: m.botId, role: m.role } }); }
        catch (err) { failed.push(`@${getBotById(m.botId).name}: ${err.message}`); }
      }
      dlg.close();
      await refreshGroupsAndRooms();
      if (groupId) state.selectedGroupId = groupId;
      showToast(failed.length ? `Created #${res.room.name}; could not add ${failed.join("; ")}` : `Created room #${res.room.name}`, failed.length ? "warn" : "info");
      window.location.hash = `#/room/${encodeURIComponent(res.room.id)}`;
    } catch (err) {
      createBtn.disabled = !canCreate();
      showToast(err.message, "error");
    }
  });
  render();
  if (f.group && f.group !== "__new") loadDocs();
}

// New bot dialog (NewBot mockup). POST /v1/bots {name, engine, acp_harness, model, fast_model, fallback_models,
// toolset, approval_policy, workspace_path}; role is not offered (new bots start with no role), rooms are joined
// afterwards with POST /v1/rooms/:id/members (the member role defaults to the bot's role).
const NEWBOT_TOOLSETS = [
  ["coding", "Read, write and edit files, run_shell, http_fetch, connectors, browser, memory, skill_save, draft_create, request_handoff, set_role, plus send_to_room, blackboard and task_update."],
  ["readonly", "read_file, list_dir, glob, grep, memory_read, recall_history, blackboard_read, set_role. Cannot change files."],
  ["research", "Coding without write_file, edit_file and run_shell: reads, searches, http_fetch, connectors, browser, notes, drafts, set_role."],
];
const NEWBOT_POLICIES = [
  ["strict", "Strict", "Asks for most actions."],
  ["balanced", "Balanced", "Default. Asks per the rules and auto-review in rules.toml."],
  ["auto", "Auto", "Runs without asking, except what rules.toml never allows."],
];

function openBotModal() {
  const f = { name: "", engine: "native", harness: "", model: "", fast: "", fbs: [], toolset: "readonly", policy: "balanced", workspace: "", rooms: new Set(), open: "", q: "", busy: false, done: null };
  const body = el("div", { className: "nr nb" });
  const footer = el("div", { className: "dialog-foot" });
  const slug = () => f.name.trim();
  const nameError = () => {
    const n = slug();
    if (!n) return "";
    if (!/^[A-Za-z0-9_-]+$/.test(n) || n === "bulk-model") return "Use letters, digits, - and _ only.";
    if (state.bots.some((b) => b.name === n)) return `@${n} already exists.`;
    return "";
  };
  const canCreate = () => !!slug() && !nameError() && !f.busy;
  const section = (title) => el("h3", { className: "nr-h", text: title });
  const seg = (items, cur, pick, aria) => el("div", { className: "nr-seg", attrs: { role: "group", "aria-label": aria } }, items.map(([key, label, mono]) => {
    const b = el("button", { type: "button", className: `sel${mono ? " mono" : ""}`, text: label, attrs: { "aria-pressed": String(cur === key) } });
    b.addEventListener("click", (e) => { e.stopPropagation(); pick(key); });
    return b;
  }));

  // Model picker: catalog from /v1/models when cached, otherwise a free-text field (aliases like @fast work too).
  const modelField = (id, label, getV, setV, { blank, rank } = {}) => {
    const choices = modelChoices();
    if (!choices.length) {
      const input = el("input", { type: "text", className: "mono", value: getV(), attrs: { placeholder: blank, "aria-label": label, autocomplete: "off" } });
      input.addEventListener("input", () => setV(input.value.trim()));
      return input;
    }
    const open = f.open === id;
    const trigger = el("button", { type: "button", className: "sel nb-model", attrs: { "aria-haspopup": "listbox", "aria-expanded": String(open), "aria-label": label } }, [
      el("span", { className: `mono${getV() ? "" : " faint"}`, text: getV() || blank }), icon("chevron", 14),
    ]);
    trigger.addEventListener("click", (e) => { e.stopPropagation(); f.open = open ? "" : id; f.q = ""; render(); });
    const wrap = el("div", { className: "nr-pop-wrap grow" }, [trigger]);
    if (open) {
      const search = el("input", { type: "text", attrs: { placeholder: "Search models, or type another and press Enter", "aria-label": `Search models for ${label}`, autocomplete: "off" }, value: f.q });
      const list = el("div", { className: "nb-opts", attrs: { role: "listbox", "aria-label": `${label} options` } });
      const pick = (v) => { setV(v); f.open = ""; f.q = ""; render(); };
      const paintList = () => {
        const q = f.q.trim().toLowerCase();
        const items = [["", blank, !getV()], ...choices.filter((c) => !q || c.toLowerCase().includes(q)).slice(0, 120).map((c) => [c, c, getV() === c])];
        list.replaceChildren(...items.map(([v, text, cur]) => {
          const o = el("button", { type: "button", className: "sel opt", text, attrs: { role: "option", "aria-selected": String(cur) } });
          o.addEventListener("click", (e) => { e.stopPropagation(); pick(v); });
          return o;
        }));
      };
      search.addEventListener("input", () => { f.q = search.value; paintList(); });
      search.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const v = search.value.trim(); if (v) pick(v); } });
      paintList();
      const pop = el("div", { className: "popover down nb-pop" }, [search, list]);
      pop.addEventListener("click", (e) => e.stopPropagation());
      wrap.appendChild(pop);
    }
    return wrap;
  };

  const paintFoot = () => {
    footer.replaceChildren();
    if (f.done) { footer.append(el("span", { className: "nr-summary" }), btn("Close", "btn-primary", () => dlg.close())); return; }
    const b = el("button", { type: "button", className: "btn btn-primary", text: f.busy ? "Creating…" : "Create bot" });
    b.disabled = !canCreate();
    b.addEventListener("click", () => swallow(create()));
    footer.append(el("span", { className: "nr-summary", text: slug() ? `@${slug()} · no role yet · ${f.rooms.size} room${f.rooms.size === 1 ? "" : "s"}` : "Name your bot to continue" }), btn("Cancel", "sel", () => dlg.close()), b);
  };

  const render = () => {
    if (f.done) { renderDone(); paintFoot(); return; }
    const nameInput = el("input", { type: "text", className: "mono", value: f.name, attrs: { placeholder: "api-dev", "aria-label": "Name", autocomplete: "off" } });
    const hint = el("div", { className: "hint" });
    const paintHint = () => { const e = nameError(); hint.className = `hint${e ? " bad" : ""}`; hint.replaceChildren(...(e ? [e] : ["Mention it as ", el("span", { className: "mono", text: `@${slug() || "api-dev"}` })])); };
    paintHint();
    nameInput.addEventListener("input", () => { f.name = nameInput.value; paintHint(); paintFoot(); });

    const kids = [
      section("Name"),
      el("div", { className: "field-row" }, [nameInput, hint]),
      section("Engine"),
      seg([["native", "Native"], ["acp", "ACP agent"]], f.engine, (k) => { f.engine = k; render(); }, "Engine"),
    ];
    if (f.engine === "acp") {
      const harness = el("input", { type: "text", className: "mono", value: f.harness, attrs: { placeholder: "opencode", "aria-label": "ACP harness", autocomplete: "off" } });
      harness.addEventListener("input", () => { f.harness = harness.value.trim(); });
      kids.push(el("div", { className: "field-row" }, [harness, el("div", { className: "hint", text: "acp_harness: the external agent this bot drives. Empty uses opencode." })]));
    } else {
      kids.push(el("div", { className: "hint", text: "Native bots run Flora's own tool loop with the model below." }));
    }
    kids.push(
      section("Model"),
      el("div", { className: "field-row" }, [el("label", { text: "Model" }), modelField("main", "Model", () => f.model, (v) => { f.model = v; }, { blank: "Default model (from config)" })]),
      el("div", { className: "field-row" }, [el("label", { text: "Fast model" }), modelField("fast", "Fast model", () => f.fast, (v) => { f.fast = v; }, { blank: "None (no auto-review or skill distillation)" })]),
      el("div", { className: "field-row" }, [el("label", { text: "Fallbacks" })]),
    );
    const fbRows = f.fbs.map((v, i) => el("div", { className: "nb-fb" }, [
      el("span", { className: "faint mono small rank", text: String(i + 1) }),
      modelField(`fb${i}`, `Fallback ${i + 1}`, () => f.fbs[i], (x) => { f.fbs[i] = x; }, { blank: "Choose a model" }),
      iconButton("up", `Move fallback ${i + 1} up`, () => { if (i > 0) { [f.fbs[i - 1], f.fbs[i]] = [f.fbs[i], f.fbs[i - 1]]; render(); } }, i === 0 ? "dim" : ""),
      iconButton("chevron", `Move fallback ${i + 1} down`, () => { if (i < f.fbs.length - 1) { [f.fbs[i + 1], f.fbs[i]] = [f.fbs[i], f.fbs[i + 1]]; render(); } }, i === f.fbs.length - 1 ? "dim" : ""),
      iconButton("close", `Remove fallback ${i + 1}`, () => { f.fbs.splice(i, 1); render(); }),
    ]));
    kids.push(...(fbRows.length ? fbRows : [el("div", { className: "hint", text: "No fallbacks." })]));
    kids.push(el("div", {}, [el("button", { type: "button", className: "sel nr-add", onClick: (e) => { e.stopPropagation(); f.fbs.push(""); render(); } }, [icon("plus", 14), "Add fallback"])]));
    kids.push(el("div", { className: "hint", text: "fallback_models are tried in order when the model fails. fast_model is used for auto-review and skill distillation. Both are stored on this bot." }));

    kids.push(
      section("Access"),
      el("div", { className: "nb-tools", attrs: { role: "group", "aria-label": "Toolset" } }, NEWBOT_TOOLSETS.map(([k, d]) => {
        const b = el("button", { type: "button", className: "sel nb-tool", attrs: { "aria-pressed": String(f.toolset === k) } }, [el("span", { className: "mono nm", text: k }), el("span", { className: "muted d", text: d }), f.toolset === k ? icon("check", 14) : el("span", { className: "ck" })]);
        b.addEventListener("click", (e) => { e.stopPropagation(); f.toolset = k; render(); });
        return b;
      })),
      el("div", { className: "nb-policy" }, [el("span", { className: "muted", text: "Approval policy" }), seg(NEWBOT_POLICIES.map(([k, l]) => [k, l]), f.policy, (k) => { f.policy = k; render(); }, "Approval policy")]),
      el("div", { className: "hint", text: NEWBOT_POLICIES.find((p) => p[0] === f.policy)[2] }),
      section("Workspace"),
    );
    const ws = el("input", { type: "text", className: "mono", value: f.workspace, attrs: { placeholder: "(optional) ~/code/payments", "aria-label": "Workspace", autocomplete: "off" } });
    ws.addEventListener("input", () => { f.workspace = ws.value.trim(); });
    kids.push(el("div", { className: "field-row" }, [ws, el("div", { className: "hint", text: "workspace_path: the directory the bot works in." })]), section("Rooms"));
    const groupName = (r) => (r.group_id && getGroupById(r.group_id) ? getGroupById(r.group_id).name : "");
    kids.push(el("div", { className: "nb-rooms", attrs: { role: "group", "aria-label": "Rooms to join" } }, state.rooms.length ? state.rooms.map((r) => {
      const on = f.rooms.has(r.id);
      const b = el("button", { type: "button", className: "sel nb-check", attrs: { role: "checkbox", "aria-checked": String(on) } }, [
        el("span", { className: `box${on ? " on" : ""}`, attrs: { "aria-hidden": "true" } }, on ? [icon("check", 12)] : []),
        el("span", { className: "faint small", text: groupName(r) }), el("span", { className: "mono", text: `#${r.name}` }),
      ]);
      b.addEventListener("click", (e) => { e.stopPropagation(); if (on) f.rooms.delete(r.id); else f.rooms.add(r.id); render(); });
      return b;
    }) : [el("div", { className: "empty", text: "No rooms yet. You can add the bot to a room later." })]));
    kids.push(el("div", { className: "hint", text: "A new bot starts with no role. It asks you what you want it to do, then picks its own role, toolset and model with set_role (applied at once, no approval). You can also set it from its profile or with /role." }));
    body.replaceChildren(...kids);
    paintFoot();
    const s = body.querySelector(".nb-pop input");
    if (s) s.focus();
  };

  const renderDone = () => {
    const d = f.done;
    const first = d.added[0];
    body.replaceChildren(
      el("div", { className: "nb-done" }, [
        el("div", { className: "t" }, [el("span", { className: "mono", text: `@${d.bot.name}` }), " is ready"]),
        el("div", { className: "ib-label", text: d.added.length ? `Added to ${d.added.length} room${d.added.length === 1 ? "" : "s"}` : "Not added to any room yet" }),
        ...d.added.map((r) => el("div", { className: "mono small", text: roomLabel(r.id) || `#${r.name}` })),
        ...d.failed.map((x) => el("div", { className: "note", text: `Could not add to ${x}` })),
        el("div", { className: "toolbar" }, [
          first ? el("a", { className: "btn btn-primary", text: `Open #${first.name}`, attrs: { href: `#/room/${enc(first.id)}` }, onClick: () => dlg.close() }) : null,
          el("a", { className: "btn sel", text: "View profile", attrs: { href: `#/bots/${enc(d.bot.id)}` }, onClick: () => dlg.close() }),
          btn("Create another", "sel", () => { Object.assign(f, { name: "", model: "", fast: "", fbs: [], harness: "", rooms: new Set(), done: null }); render(); }),
        ]),
      ]),
    );
  };

  const create = async () => {
    if (!canCreate()) return;
    const req = { name: slug(), engine: f.engine, toolset: f.toolset, approval_policy: f.policy };
    if (f.engine === "acp" && f.harness) req.acp_harness = f.harness;
    if (f.model) req.model = f.model;
    if (f.fast) req.fast_model = f.fast;
    const fbs = f.fbs.map((x) => x.trim()).filter(Boolean);
    if (fbs.length) req.fallback_models = fbs;
    if (f.workspace) req.workspace_path = f.workspace;
    f.busy = true; paintFoot();
    try {
      const created = await apiRequest("/v1/bots", { method: "POST", body: req });
      const added = []; const failed = [];
      for (const r of state.rooms.filter((x) => f.rooms.has(x.id))) {
        try { await apiRequest(`/v1/rooms/${enc(r.id)}/members`, { method: "POST", body: { bot: created.id } }); added.push(r); }
        catch (err) { failed.push(`#${r.name}: ${err.message}`); }
      }
      f.busy = false;
      f.done = { bot: created, added, failed };
      await Promise.all([refreshBots(), refreshGroupsAndRooms()]);
      state.selectedBotId = created.id;
      if (state.route.name === "bots") { resetBotSelection(); await refreshBotsView(); renderBotPane(); }
      render();
    } catch (err) {
      f.busy = false;
      paintFoot();
      showToast(err.message, "error");
    }
  };

  const dlg = openDialog({ title: "New bot", sub: "Give it a name, a model, what it can touch, and where it works.", body, wide: true, footer });
  dlg.dialog.classList.add("nb-dialog");
  body.addEventListener("click", () => { if (f.open) { f.open = ""; render(); } });
  render();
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
      for (const r of [...new Set(state.bots.map((b) => (b.role || "").trim()).filter(Boolean))].sort()) target.appendChild(el("option", { value: r, text: r }));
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
      if (state.route.name === "bots") await refreshBotsView();
      showToast(`Updated model to ${m}`);
    },
  });
}

// ============================================================ settings modal
// Sections follow Settings.dc.html. Live sections call the daemon API; the rest show the CLI
// command or file path in faint mono because no HTTP endpoint exists for them. Deep link: #/settings/<section>.
const SETTINGS_SECTIONS = [
  { key: "general", label: "General", sub: "Daemon connection for this browser, and what the daemon reports.", render: setGeneral, offline: true },
  { key: "daemon", label: "Daemon", sub: "Where florad listens, how it is reached and how to stop it.", render: setDaemon },
  { key: "providers", label: "Providers", sub: "Built-in and custom providers. Keys are set from the CLI, never from the browser.", render: setProviders },
  { key: "models", label: "Models", sub: "The catalog your connected providers offer, and where defaults live.", render: setModels },
  { key: "rules", label: "Rules & approvals", sub: "rules.toml, and each bot's approval policy.", render: setRules },
  { key: "budgets", label: "Budgets", sub: "Limits live on groups and rooms, not in config.toml. A hit stops the turn and pauses the room.", render: setBudgets },
  { key: "routines", label: "Routines & hooks", sub: "Scheduled and webhook-triggered runs. A webhook is a routine with a hook name.", render: setRoutines },
  { key: "connectors", label: "Connectors", sub: "Declarative HTTP connectors from connectors/*.toml. Bots call them with connector_call.", render: setConnectors },
  { key: "peers", label: "Peers", sub: "Other Flora daemons you federate with (peers.toml).", render: setPeers },
  { key: "egress", label: "Egress & secrets", sub: "Credentials stay in the daemon. Bots only ever see surrogate tokens.", render: setEgress },
  { key: "bridges", label: "Bridges", sub: "Telegram and Discord reach the daemon as inbound webhooks (bridges.toml).", render: setBridges },
  { key: "memory", label: "Memory", sub: "What every bot knows about you, and where long-term memory is searched.", render: setMemory },
  { key: "doctor", label: "Diagnostics", sub: "flora doctor checks the home folder and every integration.", render: setDoctor },
  { key: "appearance", label: "Appearance", sub: "How Flora looks. Stored in this browser.", render: setAppearance, offline: true },
];
let settingsSection = "general";
let settingsToken = 0;

function closeSettings() {
  settingsToken++;
  closeModalsSilently();
  if (parseHash().name === "settings") window.location.hash = state.lastViewRoute && state.lastViewRoute !== "#/settings" ? state.lastViewRoute : "#/chief";
}

const PHONE_SETTINGS_GROUPS = [
  ["Workspace", ["general", "daemon", "providers", "models", "rules", "budgets"]],
  ["Automation", ["routines", "connectors", "peers", "egress", "bridges"]],
  ["System", ["memory", "doctor"]],
];

// Phone settings: grouped rows list (#/settings) -> one detail level (#/settings/<key>) with a back button.
function openPhoneSettings(section) {
  const sec = section ? SETTINGS_SECTIONS.find((s) => s.key === section) : null;
  const tok = ++settingsToken;
  if (!sec) {
    const theme = el("div", { className: "seg", attrs: { role: "group", "aria-label": "Theme" } });
    const paint = () => { for (const b of theme.children) b.setAttribute("aria-pressed", String(b.dataset.theme === state.theme)); };
    for (const [v, label] of [["dark", "Dark"], ["light", "Light"]]) {
      theme.appendChild(el("button", { type: "button", className: "sel", text: label, attrs: { "data-theme": v, "aria-pressed": "false" }, onClick: () => { applyTheme(v); paint(); } }));
    }
    paint();
    const groups = [el("section", { className: "ps-group" }, [el("h3", { text: "Appearance" }), el("div", { className: "ps-list" }, [el("div", { className: "ps-row static" }, [el("span", { className: "ps-label", text: "Theme" }), theme])])])];
    for (const [name, keys] of PHONE_SETTINGS_GROUPS) {
      const rows = keys.map((k) => SETTINGS_SECTIONS.find((x) => x.key === k)).filter(Boolean).map((x) => {
        const value = x.key === "daemon" ? connectionHost() : "";
        return el("a", { className: "sel ps-row", attrs: { href: `#/settings/${x.key}` } }, [el("span", { className: "ps-label", text: x.label }), value ? el("span", { className: "ps-value mono", text: value }) : null, icon("forward", 16)]);
      });
      groups.push(el("section", { className: "ps-group" }, [el("h3", { text: name }), el("div", { className: "ps-list" }, rows)]));
    }
    openDialog({ title: "Settings", body: el("div", { className: "ps" }, groups), narrow: false, onClose: closeSettings, autofocus: false });
    return;
  }
  const host = el("div", { className: "set-body" });
  openDialog({ title: sec.label, sub: sec.sub, body: host, narrow: false, onClose: closeSettings, onBack: () => { window.location.hash = "#/settings"; } });
  const live = () => tok === settingsToken && host.isConnected;
  if (!sec.offline && state.connection !== "connected") {
    host.replaceChildren(el("p", { className: "empty", text: "Connect to a daemon with a bearer token in General to use this section." }));
    return;
  }
  host.replaceChildren(el("p", { className: "empty", text: "Loading..." }));
  Promise.resolve(sec.render(host, live)).catch((err) => { if (live()) host.replaceChildren(el("p", { className: "empty", text: err.message || String(err) })); });
}

function openSettings(section) {
  if (isPhone()) { openPhoneSettings(SETTINGS_SECTIONS.some((s) => s.key === section) ? section : null); return; }
  if (section && SETTINGS_SECTIONS.some((s) => s.key === section)) settingsSection = section;
  const sec = SETTINGS_SECTIONS.find((s) => s.key === settingsSection) || SETTINGS_SECTIONS[0];
  const nav = el("nav", { className: "dialog-nav pane", attrs: { "aria-label": "Settings sections" } }, [
    el("h1", { text: "Settings" }),
    el("div", { className: "items" }, SETTINGS_SECTIONS.map((s) => el("button", { type: "button", className: "sel", text: s.label, attrs: { "aria-current": s.key === sec.key ? "true" : "false" }, onClick: () => { if (s.key !== sec.key) window.location.hash = `#/settings/${s.key}`; } }))),
  ]);
  const host = el("div", { className: "set-body" });
  const dlg = openDialog({ title: sec.label, sub: sec.sub, body: host, narrow: false, nav, onClose: closeSettings });
  dlg.dialog.querySelector(".dialog-nav h1").id = "settings-h1";
  const tok = ++settingsToken;
  const live = () => tok === settingsToken && host.isConnected;
  if (!sec.offline && state.connection !== "connected") {
    host.replaceChildren(el("p", { className: "empty", text: "Connect to a daemon with a bearer token in General to use this section." }));
    return;
  }
  host.replaceChildren(el("p", { className: "empty", text: "Loading..." }));
  Promise.resolve(sec.render(host, live)).catch((err) => { if (live()) host.replaceChildren(el("p", { className: "empty", text: err.message || String(err) })); });
}

// ---- shared pieces
function setRow(label, desc, ctl, opts = {}) {
  const t = opts.forId ? el("label", { className: `t${opts.mono ? " mono" : ""}`, text: label, attrs: { for: opts.forId } }) : el("span", { className: `t${opts.mono ? " mono" : ""}`, text: label });
  const kids = ctl == null ? [] : Array.isArray(ctl) ? ctl : [ctl];
  return el("div", { className: "set-row" }, [
    el("div", { className: "lab" }, [t, desc ? el("div", { className: "d", text: desc }) : null, opts.cmd ? el("div", { className: "cmd", text: opts.cmd }) : null]),
    kids.length ? el("div", { className: `ctl${opts.wide ? " wide" : ""}` }, kids) : null,
  ]);
}
const setVal = (text) => el("div", { className: "val mono", text });
const setHeading = (text, note) => el("div", { className: "set-sub" }, [el("h3", { text }), note ? el("p", { text: note }) : null]);
const setNote = (text) => el("div", { className: "set-note", text });
const statusLine = (kind, text) => el("div", { className: "status-line" }, [el("span", { className: `dot${kind ? ` ${kind}` : ""}` }), el("span", { text })]);

function switchBtn(on, label, onToggle) {
  const b = el("button", { type: "button", className: "switch", attrs: { role: "switch", "aria-checked": String(!!on), "aria-label": label } }, [el("span", { attrs: { "aria-hidden": "true" } })]);
  b.addEventListener("click", () => { const next = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(next)); if (onToggle) onToggle(next, b); });
  return b;
}

// Quiet two-step button: the first press arms it (label changes), the second runs it. Disarms after 5 s.
function confirmBtn(label, confirmLabel, onConfirm, cls = "") {
  let armed = false, timer = null;
  const disarm = () => { armed = false; clearTimeout(timer); b.textContent = label; b.classList.remove("armed"); };
  const b = btn(label, `sel btn-warn ${cls}`.trim(), async () => {
    if (!armed) { armed = true; b.textContent = confirmLabel; b.classList.add("armed"); timer = setTimeout(disarm, 5000); return; }
    disarm();
    b.disabled = true;
    try { await onConfirm(); } catch (err) { showToast(err.message, "error"); } finally { b.disabled = false; }
  });
  return b;
}

// replaceChildren would print "null"; drop empty slots first.
function fill(host, ...kids) { host.replaceChildren(...kids.filter(Boolean)); }

function csv(text) { return String(text || "").split(",").map((s) => s.trim()).filter(Boolean); }

// ---- General
async function setGeneral(host, live) {
  const url = el("input", { type: "text", value: state.baseUrl, attrs: { placeholder: "http://127.0.0.1:7420", "aria-label": "Daemon URL", autocomplete: "off" } });
  const tok = el("input", { type: "password", value: state.token, attrs: { placeholder: "daemon.token contents", "aria-label": "Bearer token", autocomplete: "off" } });
  const status = el("div", { className: "status-line" });
  const paint = () => {
    const label = state.connection === "connected" ? "Connected" : state.connection === "auth" ? "Token required or rejected" : "Daemon unreachable";
    status.replaceChildren(el("span", { className: `dot ${state.connection === "connected" ? "ok" : state.connection === "auth" ? "warn" : "err"}` }), el("span", { text: `${label} · ${connectionHost()}` }));
  };
  paint();
  const health = el("div", { className: "set-health" });
  const loadHealth = async () => {
    try {
      const h = await apiRequest("/v1/health");
      if (!live()) return;
      const coord = getCoordinatorBot();
      health.replaceChildren(
        setRow("Version", "Reported by GET /v1/health.", setVal(h.version || "unknown")),
        setRow("Mode", "How this daemon was started.", setVal(h.mode || "unknown")),
        setRow("Bots", "Bots registered on this daemon.", setVal(String(h.bots_count ?? 0))),
        setRow("Coordinator bot", "The bot you talk to in Chief. Read-only here.", setVal(coord ? coord.name : "none"), { cmd: "coordinator_bot in config.toml" }),
      );
    } catch { if (live()) health.replaceChildren(); }
  };
  const connect = btn("Connect", "btn-primary", async () => {
    state.baseUrl = (url.value || window.location.origin).trim().replace(/\/+$/, "");
    state.token = tok.value.trim();
    localStorage.setItem(STORAGE_KEYS.baseUrl, state.baseUrl);
    localStorage.setItem(STORAGE_KEYS.token, state.token);
    await connectAndHydrate();
    paint();
    await loadHealth();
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
    health.replaceChildren();
  });
  fill(host,
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("label", { text: "Daemon URL", attrs: { for: "set-url" } }), el("div", { className: "d", text: "Where florad listens. Defaults to this page's origin; the usual local address is 127.0.0.1:7420." })]), el("div", { className: "ctl" }, [Object.assign(url, { id: "set-url" })])]),
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("label", { text: "Bearer token", attrs: { for: "set-token" } }), el("div", { className: "d", text: "Contents of daemon.token on the host. Kept in this browser's local storage." })]), el("div", { className: "ctl" }, [Object.assign(tok, { id: "set-token" }), el("div", { className: "toolbar" }, [connect, clear])])]),
    el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("span", { className: "t", text: "Status" })]), el("div", { className: "ctl" }, [status])]),
    health,
  );
  if (state.connection === "connected") await loadHealth();
}

// ---- Daemon
function bindAddress() {
  try {
    const u = new URL(state.baseUrl);
    return `${u.hostname}:${u.port || (u.protocol === "https:" ? "443" : "80")}`;
  } catch { return state.baseUrl; }
}

async function setDaemon(host, live) {
  const result = el("div", { className: "status-line" });
  const shutdown = confirmBtn("Shut down daemon", "Confirm shut down", async () => {
    await apiRequest("/v1/shutdown", { method: "POST" });
    if (state.globalSseAbort) state.globalSseAbort.abort();
    stopStream();
    state.connection = "offline";
    paintConnection();
    result.replaceChildren(el("span", { className: "dot warn" }), el("span", { text: "Stopping. The daemon stays down until you start it again." }));
    shutdown.disabled = true;
  });
  fill(host,
    setRow("Local bind", "The host and port this browser reaches, taken from the daemon URL. Bearer auth is required on every route except /v1/health, the static UI and the signed webhook and bridge endpoints.", setVal(bindAddress()), { cmd: "flora daemon start --host --port --token --remote" }),
    setRow("Bearer token", "One token for the whole daemon, in daemon.token on the host. A remote profile can read it from token_env instead of storing it.", setVal("daemon.token"), { cmd: "flora remote add <name> --url <u> --token-env <ENV>" }),
    setRow("Remote profiles", "Named daemon endpoints in config.toml; the active profile receives every CLI request. There is no remove command: edit [remotes.<name>] in config.toml.", null, { cmd: "flora remote list · flora remote use <name> · flora remote add <name> --url <u> --token-env <ENV>" }),
    setRow("Shut down daemon", "Graceful stop. Running turns end and the daemon stays down until you start it again.", [el("div", { className: "toolbar" }, [shutdown]), result], { cmd: "POST /v1/shutdown · flora daemon stop" }),
  );
}

// ---- Providers
let providerRefreshNote = "";

async function setProviders(host, live) {
  const [prov, models] = await Promise.all([apiRequest("/v1/providers"), apiRequest("/v1/models").catch(() => ({ models: [] }))]);
  if (!live()) return;
  state.models = models.models || state.models;
  const counts = new Map();
  for (const m of models.models || []) counts.set(m.provider_id, (counts.get(m.provider_id) || 0) + 1);
  const again = () => setProviders(host, live);
  const rows = (prov.providers || []).map((p) => {
    const n = counts.get(p.id) || 0;
    const statusText = `${p.configured ? "Configured" : "Not set"}${p.enabled ? "" : " · disabled"}${n ? ` · ${n} model${n === 1 ? "" : "s"}` : ""}`;
    return setRow(p.id, `${p.base_url} · wire ${p.wire}`, statusLine(p.configured && p.enabled ? "ok" : "", statusText), { mono: true, cmd: `flora auth set ${p.id} <key> · or export ${p.api_key_env}` });
  });
  const refreshBtn = btn("Refresh model catalog", "", async () => {
    refreshBtn.disabled = true;
    try {
      const r = await apiRequest("/v1/models/refresh", { method: "POST" });
      const errs = r.errors ? Object.entries(r.errors).map(([k, v]) => `${k}: ${v}`) : [];
      providerRefreshNote = `Updated ${r.updated ?? 0} model${r.updated === 1 ? "" : "s"}${(r.providers_refreshed || []).length ? ` from ${r.providers_refreshed.join(", ")}` : ""}${errs.length ? `. Errors: ${errs.join("; ")}` : ""}.`;
      await refreshModels();
    } catch (err) { providerRefreshNote = err.message; showToast(err.message, "error"); }
    if (live()) await again();
  });
  fill(host,
    ...rows,
    prov.providers && prov.providers.length ? null : el("p", { className: "empty", text: "No providers returned." }),
    setRow("Set a key", "Keys are never typed into the browser or returned by the API. Put the key in the provider's api_key_env variable, or store it with the CLI. Custom OpenAI- or Anthropic-compatible providers are added as [providers.<id>] in config.toml.", null, { cmd: "flora auth set <provider> <key>" }),
    setRow("Model catalog", providerRefreshNote || "Live list from every connected provider, cached in the daemon. Refresh after adding a key.", [el("div", { className: "toolbar" }, [refreshBtn])], { cmd: "POST /v1/models/refresh · flora models refresh" }),
  );
}

// ---- Models
async function setModels(host, live) {
  const res = await apiRequest("/v1/models");
  if (!live()) return;
  state.models = res.models || [];
  const q = el("input", { type: "text", attrs: { placeholder: "Search models", "aria-label": "Search models" } });
  const list = el("div", { className: "set-models" });
  const LIMIT = 40;
  const paint = () => {
    const needle = q.value.trim().toLowerCase();
    const byProv = new Map();
    for (const m of state.models) {
      const hay = `${m.provider_id}/${m.model_id} ${m.display_name || ""}`.toLowerCase();
      if (needle && !hay.includes(needle)) continue;
      if (!byProv.has(m.provider_id)) byProv.set(m.provider_id, []);
      byProv.get(m.provider_id).push(m);
    }
    if (!byProv.size) { list.replaceChildren(el("p", { className: "empty", text: state.models.length ? "No models match." : "The catalog is empty. Set a provider key, then refresh the catalog in Providers." })); return; }
    list.replaceChildren(...[...byProv.entries()].map(([pid, ms]) => el("div", { className: "mod-group", attrs: { role: "group", "aria-label": pid } }, [
      el("div", { className: "mod-head" }, [el("span", { className: "mono", text: pid }), el("span", { className: "faint small", text: `${ms.length} model${ms.length === 1 ? "" : "s"}` })]),
      ...ms.slice(0, LIMIT).map((m) => {
        const caps = m.capabilities || {};
        return el("div", { className: "mod-row" }, [
          el("span", { className: "mono id", text: m.model_id }),
          ...["tools", "vision", "reasoning"].filter((k) => caps[k]).map((k) => el("span", { className: "tag", text: k })),
          m.context_length ? el("span", { className: "faint small mono", text: `${fmtCount(m.context_length)} ctx` }) : null,
        ]);
      }),
      ms.length > LIMIT ? el("div", { className: "faint small mod-more", text: `${ms.length - LIMIT} more. Narrow the search to see them.` }) : null,
    ])));
  };
  q.addEventListener("input", paint);
  paint();
  fill(host,
    setRow("Catalog", `${state.models.length} model${state.models.length === 1 ? "" : "s"} cached by the daemon. Read-only; refresh it in Providers.`, null, { cmd: "GET /v1/models" }),
    q, list,
    setRow("Defaults", "default_model and [aliases] such as @fast are stored in config.toml. No endpoint returns or edits them, so they are not shown here. Bots pick their own role, toolset and model through chat.", null, { cmd: 'default_model = "<provider>/<model>" · [aliases] fast = "<provider>/<model>"' }),
    setNote("Fast model and fallbacks are set per bot, in Bots. Switch a bot's, a role's or every bot's model from the model button in a chat or the Bots page."),
  );
}

// ---- Rules & approvals
async function setRules(host, live) {
  const res = await apiRequest("/v1/rules");
  if (!live()) return;
  const ta = el("textarea", { className: "field code", value: res.content || "", attrs: { rows: 14, "aria-label": "rules.toml", spellcheck: "false" } });
  const status = el("span", { className: "note" });
  const save = btn("Save rules", "btn-primary", async () => {
    save.disabled = true;
    try {
      const r = await apiRequest("/v1/rules", { method: "PUT", body: { content: ta.value } });
      ta.value = r.content ?? ta.value;
      status.textContent = "Saved";
      showToast("rules.toml saved");
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
    save.disabled = false;
  });
  const policy = state.bots.length
    ? el("div", { className: "chips-line" }, state.bots.map((b) => el("span", { className: "tag", text: `@${b.name} · ${b.approval_policy || "balanced"}` })))
    : null;
  fill(host,
    setRow("rules.toml", "[never] paths, protected_files and commands are enforced in daemon code. Each [[auto_review]] entry has a name, an action (allow, deny or ask) and a plain-English rule, judged on the bot's own fast model. Saving checks the TOML syntax.", [ta, el("div", { className: "toolbar" }, [save, status]), el("div", { className: "cmd", text: res.path || "" })], { wide: true, cmd: "GET and PUT /v1/rules · writes rules.toml and emits rules_updated" }),
    setRow("Approval policy", "strict, balanced or auto, set per bot, not globally. Balanced is the default for new bots. Change a bot's policy on its page in Bots.", policy, { cmd: "flora bot create --policy · PATCH /v1/bots/:id", wide: true }),
    setRow("Approval scopes", "What you choose on an approval card: once, for the thread, or for the bot. Grants can carry an optional ttl in seconds.", null, { cmd: "POST /v1/approvals/:id/resolve {approved, scope: once|thread|bot, ttl_secs}" }),
  );
}

// ---- Budgets
async function setBudgets(host, live) {
  await refreshGroupsAndRooms();
  const standups = await Promise.all(state.groups.map((g) => apiRequest(`/v1/groups/${enc(g.id)}/standup`).catch(() => null)));
  if (!live()) return;
  const rows = state.groups.map((g, i) => {
    const st = standups[i];
    const lu = g.budget_usd_limit, lt = g.budget_token_limit;
    const lim = [lu != null ? `${fmtUsd(lu)} USD` : null, lt != null ? `${fmtCount(lt)} tokens` : null].filter(Boolean).join(" · ");
    const ctl = [];
    if (st) {
      const usd = Number(st.estimated_usd || 0);
      ctl.push(el("div", { className: "bud-head" }, [el("span", { className: "faint small", text: "spend" }), el("span", { className: "spacer" }), el("span", { className: "num", text: lu != null ? `${fmtUsd(usd)} of ${fmtUsd(lu)}` : fmtUsd(usd) })]));
      if (lu) ctl.push(usageBar((usd / lu) * 100, `${Math.round((usd / lu) * 100)} percent of the ${g.name} USD budget used`));
      if (lt) {
        ctl.push(el("div", { className: "bud-head" }, [el("span", { className: "faint small", text: "tokens" }), el("span", { className: "spacer" }), el("span", { className: "num", text: `${fmtCount(st.total_tokens)} of ${fmtCount(lt)}` })]));
        ctl.push(usageBar((Number(st.total_tokens || 0) / lt) * 100, `${Math.round((Number(st.total_tokens || 0) / lt) * 100)} percent of the ${g.name} token budget used`));
      }
    }
    return setRow(g.name, lim ? `Limit ${lim}.` : "No budget set.", ctl, { mono: true });
  });
  const roomRows = state.rooms.map((r) => {
    const g = r.group_id ? getGroupById(r.group_id) : null;
    return el("tr", {}, [el("td", { className: "mono", text: `${g ? `${g.name}/` : ""}#${r.name}` }), el("td", { className: "num", text: String(r.max_hops ?? "") }), el("td", { className: "num", text: r.budget_usd_limit != null ? fmtUsd(r.budget_usd_limit) : "none" }), el("td", { className: "dim", text: r.paused ? "paused" : "" })]);
  });
  fill(host,
    setHeading("Groups", "Spend is the group's estimated_usd from its standup report."),
    ...(rows.length ? rows : [el("p", { className: "empty", text: "No groups yet." })]),
    setRow("Setting limits", "A group takes budget_usd_limit and budget_token_limit, a room takes max_hops and budget_usd_limit. They are set when the group or room is created; there is no endpoint to edit them afterwards.", null, { cmd: "flora group create --budget-usd --budget-tokens · flora room create --max-hops --budget-usd" }),
    roomRows.length ? setHeading("Rooms", "max_hops is the number of bot-to-bot turns per trigger (default 12).") : null,
    roomRows.length ? el("div", { className: "tbl-wrap" }, [el("table", { className: "tbl" }, [el("thead", {}, [el("tr", {}, [el("th", { text: "Room", attrs: { scope: "col" } }), el("th", { className: "num", text: "max_hops", attrs: { scope: "col" } }), el("th", { className: "num", text: "USD limit", attrs: { scope: "col" } }), el("th", { attrs: { scope: "col" } })])]), el("tbody", {}, roomRows)])]) : null,
    setNote("Hard stop only. A room over its budget is paused and emits budget_exceeded; three no-progress bounces between the same pair pause it too (ping_pong_paused). There is no soft warning."),
  );
}

// ---- Routines & hooks
const routineUi = { newOpen: false, secret: null };

async function setRoutines(host, live) {
  const res = await apiRequest("/v1/routines");
  if (!live()) return;
  const again = () => setRoutines(host, live);
  const items = res.routines || [];
  const rows = items.map((r) => {
    const bits = [
      r.bot_id ? botLabel(r.bot_id) : null,
      r.room_id ? roomLabel(r.room_id) : null,
      r.trigger_type === "webhook" ? `webhook ${r.hook_name || ""}` : `${r.trigger_type} ${r.schedule_expr || ""}`,
      r.mode,
      r.quiet_no_reply ? "quiet" : null,
      r.trigger_type === "webhook" ? (r.has_secret ? "secret set" : "no secret") : (r.next_run_at ? `next ${fmtFull(r.next_run_at)}` : null),
      r.last_run_at ? `last ${fmtAgo(r.last_run_at)}` : null,
    ].filter(Boolean);
    const sw = switchBtn(r.enabled, `${r.name} enabled`, async (on, b) => {
      try { await apiRequest(`/v1/routines/${enc(r.id)}`, { method: "PATCH", body: { enabled: on } }); showToast(`${r.name} ${on ? "enabled" : "disabled"}`); }
      catch (err) { b.setAttribute("aria-checked", String(!on)); showToast(err.message, "error"); }
    });
    const del = confirmBtn("Delete", "Confirm delete", async () => { await apiRequest(`/v1/routines/${enc(r.id)}`, { method: "DELETE" }); showToast(`Deleted ${r.name}`); if (live()) await again(); });
    return setRow(r.name, bits.join(" · "), [el("div", { className: "toolbar" }, [sw, del])], { mono: true, cmd: r.trigger_type === "webhook" && r.hook_name ? `POST /v1/hooks/${r.hook_name}` : "PATCH /v1/routines/:id · DELETE /v1/routines/:id" });
  });
  fill(host,
    ...(rows.length ? rows : [el("p", { className: "empty", text: "No routines yet." })]),
    routineUi.secret ? setRow(`Webhook secret for ${routineUi.secret.name}`, "Shown once. The daemon never returns it again.", [setVal(routineUi.secret.value), el("div", { className: "toolbar" }, [btn("Copy", "sel btn-sm", () => copyText(routineUi.secret.value)), btn("Dismiss", "sel btn-sm btn-quiet", () => { routineUi.secret = null; swallow(again()); })])], { wide: true }) : null,
    routineForm(host, live, again),
    setRow("Webhooks", "A webhook routine runs when its endpoint is called. Calls are authenticated by an HMAC signature or a secret header, not by the bearer token.", null, { cmd: "POST /v1/hooks/:name · X-Flora-Signature or X-Hub-Signature-256 (HMAC-SHA256 of the body) · or X-Flora-Hook-Secret" }),
    setRow("Modes", "read_only (default) only reads. draft_first stages drafts for you to approve. act runs the work. Quiet suppresses NO_REPLY and ACK_SILENT replies.", null, { cmd: "Events: routine_created, routine_triggered, routine_completed" }),
  );
}

function routineForm(host, live, again) {
  const toggle = btn(routineUi.newOpen ? "Cancel" : "+ New routine", "sel btn-sm", () => { routineUi.newOpen = !routineUi.newOpen; swallow(again()); });
  const head = el("div", { className: "set-sub row" }, [el("h3", { text: "Create routine" }), toggle]);
  if (!routineUi.newOpen) return head;
  const name = el("input", { type: "text", attrs: { required: true, placeholder: "daily-standup" } });
  const prompt = el("textarea", { className: "field", attrs: { rows: 3, required: true, placeholder: "What the bot should do each time" } });
  const botSel = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(none)" }), ...state.bots.map((b) => el("option", { value: b.id, text: `@${b.name}` }))]);
  const roomSel = el("select", { className: "sel-input" }, [el("option", { value: "", text: "(none)" }), ...state.rooms.map((r) => el("option", { value: r.id, text: roomLabel(r.id) }))]);
  const kind = el("select", { className: "sel-input" }, [el("option", { value: "schedule", text: "Schedule (cron or interval)" }), el("option", { value: "webhook", text: "Webhook" })]);
  const sched = el("input", { type: "text", className: "mono", attrs: { placeholder: "0 9 * * 1-5  or  @every 30m" } });
  const hook = el("input", { type: "text", className: "mono", attrs: { placeholder: "ci-failed (defaults to the name)" } });
  const mode = el("select", { className: "sel-input" }, ["read_only", "draft_first", "act"].map((m) => el("option", { value: m, text: m })));
  let quiet = true;
  const quietSw = switchBtn(true, "Quiet NO_REPLY", (on) => { quiet = on; });
  const schedRow = fieldRow("Schedule", sched, "A cron expression or an interval such as @every 30m.");
  const hookRow = fieldRow("Hook name", hook, "Served at POST /v1/hooks/<name>. A secret is generated and shown once.");
  const paintKind = () => { schedRow.classList.toggle("hidden", kind.value === "webhook"); hookRow.classList.toggle("hidden", kind.value !== "webhook"); };
  kind.addEventListener("change", paintKind);
  paintKind();
  const submit = el("button", { type: "submit", className: "btn btn-primary", text: "Create routine" });
  const form = el("form", { className: "form-grid set-form" }, [
    fieldRow("Name", name), fieldRow("Prompt", prompt),
    el("div", { className: "form-two" }, [fieldRow("Bot", botSel), fieldRow("Room", roomSel)]),
    fieldRow("Trigger", kind), schedRow, hookRow, fieldRow("Mode", mode),
    el("div", { className: "switch-row" }, [quietSw, el("span", { text: "Quiet: suppress NO_REPLY and ACK_SILENT replies" })]),
    el("div", { className: "form-actions" }, [submit]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!botSel.value && !roomSel.value) { showToast("Choose a bot or a room for the routine to run in.", "error"); return; }
    const body = { name: name.value.trim(), prompt: prompt.value.trim(), mode: mode.value, quiet_no_reply: quiet };
    if (botSel.value) body.bot_id = botSel.value;
    if (roomSel.value) body.room_id = roomSel.value;
    if (kind.value === "webhook") { body.trigger_type = "webhook"; if (hook.value.trim()) body.hook_name = hook.value.trim(); }
    else { if (!sched.value.trim()) { showToast("A schedule is required.", "error"); return; } body.schedule_expr = sched.value.trim(); }
    submit.disabled = true;
    try {
      const r = await apiRequest("/v1/routines", { method: "POST", body });
      routineUi.newOpen = false;
      routineUi.secret = r.generated_hook_secret ? { name: r.routine.name, value: r.generated_hook_secret } : null;
      showToast(`Created ${r.routine.name}`);
      if (live()) await again();
    } catch (err) { showToast(err.message, "error"); submit.disabled = false; }
  });
  return el("div", {}, [head, form]);
}

// ---- Connectors
const connUi = { newOpen: false };
const CONNECTOR_PLACEHOLDER = 'name = "GitHub REST"\ndescription = "Read issues"\nbase_url = "https://api.github.com"\nauth_header = "Authorization"\nauth_prefix = "Bearer "\nauth_surrogate_name = "github"\nallowed_hosts = ["api.github.com"]\n\n[[operations]]\nid = "list_issues"\nmethod = "GET"\npath_template = "/repos/{owner}/{repo}/issues"\ndescription = "List open issues"\nrisk_level = "readonly"';

async function setConnectors(host, live) {
  const res = await apiRequest("/v1/connectors");
  if (!live()) return;
  const again = () => setConnectors(host, live);
  const rows = (res.connectors || []).map((c) => setRow(c.slug, `${c.name || c.slug} · ${c.base_url} · ${c.auth_header}${c.auth_surrogate_name ? ` via surrogate ${c.auth_surrogate_name}` : ""} · hosts ${(c.allowed_hosts || []).join(", ")}`,
    el("div", { className: "ops" }, (c.operations || []).map((op) => el("div", { className: "op" }, [el("span", { className: "mono", text: `${op.method} ${op.id}` }), el("span", { className: `tag${op.risk_level === "external" ? " warn" : ""}`, text: op.risk_level })]))),
    { mono: true, cmd: `connectors/${c.slug}.toml · flora connector invoke ${c.slug} <op_id>` }));
  const toggle = btn(connUi.newOpen ? "Cancel" : "+ Register connector", "sel btn-sm", () => { connUi.newOpen = !connUi.newOpen; swallow(again()); });
  let formNode = null;
  if (connUi.newOpen) {
    const slug = el("input", { type: "text", className: "mono", attrs: { required: true, placeholder: "github" } });
    const toml = el("textarea", { className: "field code", attrs: { rows: 12, required: true, spellcheck: "false", placeholder: CONNECTOR_PLACEHOLDER } });
    const submit = el("button", { type: "submit", className: "btn btn-primary", text: "Register connector" });
    formNode = el("form", { className: "form-grid set-form" }, [fieldRow("Slug", slug, "Sanitized to [a-z0-9-]. Saved as connectors/<slug>.toml."), fieldRow("Connector TOML", toml, "Validated on save: base_url must match allowed_hosts; any method except GET and HEAD is forced to risk external."), el("div", { className: "form-actions" }, [submit])]);
    formNode.addEventListener("submit", async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const c = await apiRequest("/v1/connectors", { method: "POST", body: { slug: slug.value.trim(), toml: toml.value } });
        connUi.newOpen = false;
        showToast(`Registered ${c.slug}`);
        if (live()) await again();
      } catch (err) { showToast(err.message, "error"); submit.disabled = false; }
    });
  }
  fill(host,
    ...(rows.length ? rows : [el("p", { className: "empty", text: "No connectors registered." })]),
    el("div", { className: "set-sub row" }, [el("h3", { text: "Register connector" }), toggle]), formNode,
    setRow("Risk", "Operations default to readonly. Any method except GET and HEAD is forced to external, so it asks first. Path placeholders are {param}; traversal is rejected. Available to the coding, research and coordinator toolsets.", null, { cmd: "GET /v1/connectors · POST /v1/connectors {slug, toml} · POST /v1/connectors/:slug/invoke" }),
  );
}

// ---- Peers
const peerUi = { newOpen: false };

async function setPeers(host, live) {
  const res = await apiRequest("/v1/federation/peers");
  if (!live()) return;
  const again = () => setPeers(host, live);
  const rows = (res.peers || []).map((p) => {
    const out = el("div", { className: "status-line" });
    const ping = btn("Ping", "sel btn-sm", async () => {
      ping.disabled = true;
      out.replaceChildren(el("span", { text: "Pinging..." }));
      try {
        const s = await apiRequest(`/v1/federation/peers/${enc(p.name)}/ping`, { method: "POST" });
        out.replaceChildren(el("span", { className: `dot ${s.reachable ? "ok" : "warn"}` }), el("span", { text: s.reachable ? `Reachable · v${s.version || "?"} · ${s.mode || ""}` : `Unreachable${s.error ? `: ${s.error}` : ""}` }));
      } catch (err) { out.replaceChildren(el("span", { className: "dot warn" }), el("span", { text: err.message })); }
      ping.disabled = false;
    });
    const rm = confirmBtn("Remove", "Confirm remove", async () => { await apiRequest(`/v1/federation/peers/${enc(p.name)}`, { method: "DELETE" }); showToast(`Removed ${p.name}`); if (live()) await again(); });
    return setRow(p.name, `${p.url} · ${p.enabled ? "enabled" : "disabled"}${(p.capabilities || []).length ? ` · ${p.capabilities.join(", ")}` : ""}`, [el("div", { className: "toolbar" }, [ping, rm]), out], { mono: true, cmd: `POST /v1/federation/peers/${p.name}/ping · flora peer ping ${p.name}` });
  });
  const toggle = btn(peerUi.newOpen ? "Cancel" : "+ Add peer", "sel btn-sm", () => { peerUi.newOpen = !peerUi.newOpen; swallow(again()); });
  let formNode = null;
  if (peerUi.newOpen) {
    const name = el("input", { type: "text", className: "mono", attrs: { required: true, placeholder: "home-lab" } });
    const url = el("input", { type: "text", className: "mono", attrs: { required: true, placeholder: "https://lab.example.net:7420" } });
    const token = el("input", { type: "password", attrs: { required: true, autocomplete: "off", placeholder: "the peer's daemon token" } });
    const caps = el("input", { type: "text", attrs: { placeholder: "comma separated (optional)" } });
    let enabled = true;
    const sw = switchBtn(true, "Enabled", (on) => { enabled = on; });
    const submit = el("button", { type: "submit", className: "btn btn-primary", text: "Add peer" });
    formNode = el("form", { className: "form-grid set-form" }, [
      el("div", { className: "form-two" }, [fieldRow("Name", name, "Letters, digits, . _ -"), fieldRow("URL", url)]),
      fieldRow("Bearer token", token, "Stored in peers.toml on the daemon host. Never returned by the API."), fieldRow("Capabilities", caps),
      el("div", { className: "switch-row" }, [sw, el("span", { text: "Enabled" })]), el("div", { className: "form-actions" }, [submit]),
    ]);
    formNode.addEventListener("submit", async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const p = await apiRequest("/v1/federation/peers", { method: "POST", body: { name: name.value.trim(), url: url.value.trim(), bearer_token: token.value, capabilities: csv(caps.value), enabled } });
        token.value = "";
        peerUi.newOpen = false;
        showToast(`Added peer ${p.name}`);
        if (live()) await again();
      } catch (err) { showToast(err.message, "error"); submit.disabled = false; }
    });
  }
  fill(host,
    ...(rows.length ? rows : [el("p", { className: "empty", text: "No peers configured." })]),
    el("div", { className: "set-sub row" }, [el("h3", { text: "Add peer" }), toggle]), formNode,
    setRow("Coordinator tools", "The coordinator can call list_peers (readonly) and relay_to_peer (external, asks first). Relays stop after max_hops 4.", null, { cmd: "flora peer add <name> --url <u> --token-env <ENV> · flora peer remove <name>" }),
  );
}

// ---- Egress & secrets
const egressUi = { newOpen: false };

async function setEgress(host, live) {
  const res = await apiRequest("/v1/egress/credentials");
  if (!live()) return;
  const again = () => setEgress(host, live);
  const rows = (res.credentials || []).map((c) => setRow(c.name, `allowed_hosts ${(c.allowed_hosts || []).join(", ") || "none"} · ${c.require_https ? "https required" : "http allowed"}`, [el("div", { className: "cap" }, ["Surrogate token"]), setVal(c.surrogate)], { mono: true, cmd: "The secret value is never returned." }));
  const toggle = btn(egressUi.newOpen ? "Cancel" : "+ Add credential", "sel btn-sm", () => { egressUi.newOpen = !egressUi.newOpen; swallow(again()); });
  let formNode = null;
  if (egressUi.newOpen) {
    const name = el("input", { type: "text", className: "mono", attrs: { required: true, placeholder: "github_token" } });
    const secret = el("input", { type: "password", attrs: { required: true, autocomplete: "off", placeholder: "the secret value" } });
    const hosts = el("input", { type: "text", className: "mono", attrs: { required: true, placeholder: "api.github.com, uploads.github.com" } });
    let https = true;
    const sw = switchBtn(true, "Require https", (on) => { https = on; });
    const submit = el("button", { type: "submit", className: "btn btn-primary", text: "Add credential" });
    formNode = el("form", { className: "form-grid set-form", attrs: { autocomplete: "off" } }, [
      fieldRow("Name", name), fieldRow("Secret", secret, "Sent once and held in the daemon's memory. It is never shown again and is lost on daemon restart; for a durable one use egress.toml with env_var."),
      fieldRow("Allowed hosts", hosts, "Comma separated. Outbound calls carrying the surrogate are only allowed to these."),
      el("div", { className: "switch-row" }, [sw, el("span", { text: "Require https" })]), el("div", { className: "form-actions" }, [submit]),
    ]);
    formNode.addEventListener("submit", async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const c = await apiRequest("/v1/egress/credentials", { method: "POST", body: { name: name.value.trim(), secret: secret.value, allowed_hosts: csv(hosts.value), require_https: https } });
        secret.value = "";
        egressUi.newOpen = false;
        showToast(`Added credential ${c.name}`);
        if (live()) await again();
      } catch (err) { showToast(err.message, "error"); submit.disabled = false; }
    });
  }
  fill(host,
    ...(rows.length ? rows : [el("p", { className: "empty", text: "No credentials registered." })]),
    el("div", { className: "set-sub row" }, [el("h3", { text: "Add credential" }), toggle]), formNode,
    setRow("Durable credentials", "Put them in egress.toml as [[credentials]] name, env_var, allowed_hosts, require_https. Only the env var name is stored; a plaintext secret in egress.toml stops the daemon from starting.", null, { cmd: "flora egress add <name> --secret-env <ENV> --hosts a,b [--allow-http]" }),
    setRow("Surrogate format", "Bots and connectors only ever see a surrogate token. The daemon swaps in the real value for allowed hosts.", setVal("flora_surrogate_<name>_<hash>")),
    setRow("SSRF guard", "Requests to private addresses are refused, and a blocked call emits egress_blocked {host, name, reason, scheme}. Tool output is scrubbed of secrets.", null, { cmd: "override: FLORA_ALLOW_PRIVATE_CONNECTORS=1" }),
  );
}

// ---- Bridges (guidance only: no API returns bridges.toml)
function setBridges(host) {
  fill(host,
    setRow("Telegram", "Inbound webhook. Verified with a constant-time secret; if none is configured, normal bearer auth applies.", setVal("POST /v1/bridges/telegram\nX-Telegram-Bot-Api-Secret-Token"), { cmd: "telegram_secret in bridges.toml · env FLORA_TELEGRAM_BRIDGE_SECRET" }),
    setRow("Discord", "Inbound webhook with the same rules.", setVal("POST /v1/bridges/discord\nX-Flora-Bridge-Secret"), { cmd: "discord_secret in bridges.toml · env FLORA_DISCORD_BRIDGE_SECRET" }),
    setRow("Routes", "Each [[routes]] entry maps a chat channel to a room. A message from an unmapped channel goes to the coordinator on thread bridge:<platform>:<channel_id>. The daemon only receives webhooks; a thin runner sends replies.", null, { cmd: '~/.flora/bridges.toml (or $FLORA_HOME/bridges.toml) · [[routes]] platform, channel_id, target_kind = "room", target_ref = "group/#room"' }),
    setRow("Commands", "Typed in a mapped chat. Replies are chunked to 4096 characters for Telegram and 2000 for Discord.", setVal("/approve <id> [once|thread|bot]\n/deny <id>\n/resume <id> [note]\n/standup [group]"), { cmd: "Events: bridge_message_received" }),
    setNote("Bridge configuration has no API, so it is not shown here. Edit bridges.toml on the daemon host and run flora doctor to check it."),
  );
}

// ---- Memory
async function setMemory(host, live) {
  const res = await apiRequest("/v1/memory/user");
  if (!live()) return;
  const ta = el("textarea", { className: "field code", value: res.content || "", attrs: { rows: 10, "aria-label": "USER.md", spellcheck: "false" } });
  const status = el("span", { className: "note" });
  const save = btn("Save USER.md", "btn-primary", async () => {
    save.disabled = true;
    try {
      const r = await apiRequest("/v1/memory/user", { method: "PUT", body: { content: ta.value } });
      ta.value = r.content ?? ta.value;
      status.textContent = r.redacted ? "Saved (secrets redacted)" : "Saved";
      showToast(r.redacted ? "USER.md saved with secret redaction" : "USER.md saved");
    } catch (err) { status.textContent = err.message; showToast(err.message, "error"); }
    save.disabled = false;
  });
  fill(host,
    setRow("USER.md", "One profile file, read by every bot in every group. Not a blackboard doc. Writes are scanned for prompt-injection directives and secret-scrubbed.", [ta, el("div", { className: "toolbar" }, [save, status]), el("div", { className: "cmd", text: res.path || "" })], { wide: true, cmd: "GET and PUT /v1/memory/user · emits user_updated" }),
    setRow("Memory provider", "local_fts (default) searches this daemon only. http adds a remote store (POST <base>/v1/memory/search and /store). composite searches both, local first, and a remote failure falls back silently. No endpoint returns the active kind, so it is not shown.", null, { cmd: "kind = local_fts | http | composite · base_url, api_key, timeout_secs in memory_provider.toml · env FLORA_MEMORY_PROVIDER_URL" }),
    setRow("Per bot", "MEMORY.md, SOUL.md, learned skills and recall search are edited per bot, in Bots.", null),
  );
}

// ---- Diagnostics
const DOCTOR_CHECKS = [
  ["home_config", "Home folder exists, config.toml and rules.toml parse, USER.md and rules.toml are present."],
  ["database", "flora.db opens and the bots and room_groups tables can be read."],
  ["providers", "At least one provider has an API key."],
  ["daemon", "The configured daemon endpoint answers /v1/health."],
  ["egress", "egress.toml is valid, has no plaintext secret, and each env_var is set."],
  ["connectors", "Every connectors/*.toml validates."],
  ["bridges", "bridges.toml parses; route count and which secrets are set."],
  ["memory_provider", "memory_provider.toml kind and base_url are valid."],
  ["peers", "peers.toml is valid; with --ping-peers each enabled peer is probed."],
  ["browser_bridge", "FLORA_BROWSER_BRIDGE_URL, optional, is a valid URL."],
];

async function setDoctor(host, live) {
  const tryGet = (p) => apiRequest(p).catch(() => null);
  const [health, prov, egress, conns, peers] = await Promise.all([tryGet("/v1/health"), tryGet("/v1/providers"), tryGet("/v1/egress/credentials"), tryGet("/v1/connectors"), tryGet("/v1/federation/peers")]);
  if (!live()) return;
  const configured = prov ? (prov.providers || []).filter((p) => p.configured && p.enabled) : null;
  const fact = (name, text) => setRow(name, text, null, { mono: true });
  const facts = [
    health ? fact("daemon", `${bindAddress()} answers /v1/health · version ${health.version} · mode ${health.mode}`) : null,
    fact("bots and groups", `${state.bots.length} bot${state.bots.length === 1 ? "" : "s"}, ${state.groups.length} group${state.groups.length === 1 ? "" : "s"}, ${state.rooms.length} room${state.rooms.length === 1 ? "" : "s"}`),
    configured ? fact("providers", configured.length ? `${configured.length} with a key: ${configured.map((p) => p.id).join(", ")}` : "none has a key yet") : null,
    egress ? fact("egress", `${(egress.credentials || []).length} credential${(egress.credentials || []).length === 1 ? "" : "s"} registered`) : null,
    conns ? fact("connectors", `${(conns.connectors || []).length} registered, ${(conns.connectors || []).reduce((n, c) => n + (c.operations || []).length, 0)} operation(s)`) : null,
    peers ? fact("peers", `${(peers.peers || []).length} configured, ${(peers.peers || []).filter((p) => p.enabled).length} enabled`) : null,
  ].filter(Boolean);
  fill(host,
    setRow("Run checks", "flora doctor runs from the CLI only; there is no HTTP endpoint. --ping-peers also contacts each peer. --json adds ok = no failed checks. Each check reports pass, warn or fail with a hint.", null, { cmd: "flora doctor [--json] [--ping-peers]" }),
    setHeading("Live from the daemon", "Read from the same API the other sections use. This is not the doctor result."),
    ...facts,
    setHeading("What flora doctor checks", "In this order."),
    ...DOCTOR_CHECKS.map(([n, d]) => setRow(n, d, null, { mono: true })),
  );
}

// ---- Appearance
function setAppearance(host) {
  const seg = el("div", { className: "seg", attrs: { role: "group", "aria-label": "Theme" } });
  const paint = () => { for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.theme === state.theme)); };
  for (const [v, label] of [["dark", "Dark"], ["light", "Light"]]) {
    const b = el("button", { type: "button", className: "sel", text: label, attrs: { "data-theme": v, "aria-pressed": "false" } });
    b.addEventListener("click", () => { applyTheme(v); paint(); });
    seg.appendChild(b);
  }
  paint();
  host.replaceChildren(el("div", { className: "set-row" }, [el("div", { className: "lab" }, [el("span", { className: "t", text: "Theme" }), el("div", { className: "d", text: "Stored in this browser as flora.theme." })]), el("div", { className: "ctl" }, [seg])]));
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
  $("btn-new-room").addEventListener("click", () => { if (state.token) openNavNewRoom(null, "top"); });
  $("form-quick-auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tok = $("input-quick-token").value.trim();
    if (!tok) return;
    state.token = tok;
    localStorage.setItem(STORAGE_KEYS.token, tok);
    $("input-quick-token").value = "";
    await connectAndHydrate();
  });
  setupChrome();
  document.addEventListener("keydown", (e) => {
    const modal = $("modal-root").firstChild;
    if (e.key === "Tab") {
      if (modal) trapTab(e, modal.querySelector(".dialog") || modal);
      else if (drawerOpen()) trapTab(e, $("nav"));
      else if ($("aside").classList.contains("sheet-open")) trapTab(e, $("aside"));
      return;
    }
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (modal) {
      // Esc peels one layer: an open popover first (its dialog body listens for outside clicks), then the dialog.
      if (modal.querySelector(".popover:not(.hidden)")) {
        const content = modal.querySelector(".dialog-body > *");
        if (content) { content.click(); return; }
      }
      const x = modal.querySelector('.dialog-head [aria-label="Close"]');
      if (x) x.click();
    } else if (drawerOpen()) closeDrawer();
    else if ($("aside").classList.contains("sheet-open")) closeAsideSheet();
  });
}

applyTheme(state.theme);
paintConnection();
setupEventListeners();
state.route = parseHash().name === "settings" ? { name: "chief", arg: null } : parseHash();
connectAndHydrate().then(() => { if (parseHash().name === "settings") swallow(onRouteChange()); });
// Exposed so the test constraint and external tooling can find the stream client.
window.floraConnectSSE = connectSSE;
