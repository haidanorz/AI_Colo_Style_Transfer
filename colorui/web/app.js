const $app = document.getElementById("app");

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

const fileUrl = (path) => {
  if (!path) return "";
  if (typeof window.__COLORUI_MOCK__ === "function") {
    const normalized = String(path).replace(/\\/g, "/");
    return normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized}`;
  }
  return `/api/media?path=${encodeURIComponent(path)}`;
};

const media = (path, width = 900) => {
  if (!path) return "";
  if (typeof window.__COLORUI_MOCK__ === "function") {
    const normalized = String(path).replace(/\\/g, "/");
    return normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized}`;
  }
  return `/api/media?path=${encodeURIComponent(path)}&w=${width}`;
};

const STATUS = {
  completed: ["已完成", "ok"],
  failed: ["失败", "bad"],
  initialized: ["已初始化", "mute"],
  applying: ["写入中", "warn"],
  rendering: ["渲染中", "info"],
  evaluating: ["评价中", "info"],
  exporting: ["导出中", "info"],
  restoring: ["恢复中", "info"],
  running: ["进行中", "info"],
  draft: ["draft", "warn"],
  published: ["published", "ok"],
  unknown: ["未知", "mute"],
};

const STOP = {
  goal_met: "目标达成",
  no_progress: "无改善",
  regression: "结果变差",
  interface_failure: "接口失败",
  model_restore: "模型请求恢复",
};

const IMPROVEMENT = { better: "更好", same: "持平", worse: "更差" };
const VERDICT = { met: "符合", partial: "部分符合", not_met: "不符合", failed: "失败", unknown: "未判定" };
const EVIDENCE = {
  runtime_reference: "指纹引用",
  experimental_prior: "实验先验",
  narrative_only: "叙事",
  planner_judgement: "计划判断",
  target_adaptive: "针对本图",
  unsupported: "无依据",
};

const VERDICT_LABEL = {
  style: "风格一致性",
  branch: "分支一致性",
  technical: "技术质量",
  content: "内容保留",
};

const LIVE_STATUSES = new Set(["initialized", "applying", "rendering", "evaluating", "exporting", "restoring"]);
let sessionLiveTimer = null;

const state = {
  route: "/",
  health: null,
  overview: null,
  sessions: null,
  packages: null,
  settings: null,
  detail: null,
  pick: 0,
  roundData: null,
  compare: { a: "original", b: "original", pos: 50 },
  filters: { q: "", status: "all" },
  clearKey: false,
  toastTimer: null,
  pendingSession: null,
  decode: {
    photo: "",
    package: "",
    intent: "",
    rounds: 3,
    strength: 1.0,
    readiness: null,
    busy: false,
    error: "",
  },
  build: {
    input_dir: "",
    output_dir: "",
    build_root: "",
    out_dir: "",
    limit: 0,
    max_images: 0,
    overwrite: false,
    preflight: null,
    status: null,
    job: null,
    final: null,
    pkg: null,
    autoFinalize: false,
    error: "",
    busy: "",
  },
};

async function api(path, options = {}) {
  if (typeof window.__COLORUI_MOCK__ === "function") {
    return window.__COLORUI_MOCK__(path, options);
  }
  const opts = { headers: {}, ...options };
  if (opts.body && typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
  if (opts.body) opts.headers["Content-Type"] = "application/json";
  const resp = await fetch(path, opts);
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok) {
    const message = (data && (data.error || data.message)) || `HTTP ${resp.status}`;
    throw new Error(message);
  }
  return data;
}

function fmtTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString("zh-CN", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDuration(seconds) {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds} 秒`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function pct(value, digits = 1) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return `${(Number(value) * 100).toFixed(digits)}%`;
}

function num(value, digits = 2) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return Number(value).toFixed(digits);
}

function age(seconds) {
  if (seconds == null) return "未知";
  if (seconds < 120) return `${Math.round(seconds)} 秒前`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} 小时前`;
  return `${Math.round(seconds / 86400)} 天前`;
}

function pill(text, kind = "mute") {
  return `<span class="pill ${kind}"><span class="dot"></span>${esc(text)}</span>`;
}

function statusPill(status) {
  const [label, kind] = STATUS[status] || STATUS.unknown;
  return pill(label, kind);
}

function toast(message) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = message;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.remove(), 2600);
}

function icon(name) {
  const paths = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    box: '<path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    layers: '<path d="M12 4 4 8.5 12 13l8-4.5z"/><path d="m4 13 8 4.5 8-4.5"/><path d="m4 17.5 8 4.5 8-4.5"/>',
    camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ""}</svg>`;
}

function themeMode() {
  try {
    return localStorage.getItem("colorui.theme") || "auto";
  } catch {
    return "auto";
  }
}

function themeLabel() {
  const mode = themeMode();
  return mode === "light" ? "浅色" : mode === "dark" ? "深色" : "跟随系统";
}

function applyTheme(mode) {
  try {
    localStorage.setItem("colorui.theme", mode);
  } catch {
    /* file:// 下可能禁用 localStorage */
  }
  if (mode === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = mode;
  const button = document.querySelector('[data-act="theme"]');
  if (button) button.textContent = `主题：${themeLabel()}`;
}

function cycleTheme() {
  const order = ["auto", "light", "dark"];
  const next = order[(order.indexOf(themeMode()) + 1) % order.length];
  applyTheme(next);
  toast(`主题：${themeLabel()}`);
}

applyTheme(themeMode());

function shell(active, content) {
  const nav = [
    ["/decode", "调色", "camera"],
    ["/overview", "总览", "grid"],
    ["/sessions", "会话", "film"],
    ["/build", "建档", "layers"],
    ["/packages", "指纹包", "box"],
    ["/settings", "设置", "sliders"],
  ];
  const isActive = (path) => active === path || active.startsWith(path + "/");
  return `<div class="app">
    <aside class="sidebar">
      <a class="brand" href="#/decode">
        <div class="brand-mark">调</div>
        <div>
          <div class="brand-name">调色工作台</div>
          <div class="brand-sub">colorui · 本地工作台</div>
        </div>
      </a>
      <nav class="nav">
        ${nav.map(([path, label, ic]) => `<a href="#${path}" class="${isActive(path) ? "active" : ""}">${icon(ic)}<span>${label}</span></a>`).join("")}
      </nav>
      <div class="sidebar-foot">
        ${typeof window.__COLORUI_MOCK__ === "function" ? `<div class="preview-badge">静态预览 · 模拟数据</div>` : ""}
        <div><b>浏览只读 · 写操作显式</b></div>
        <div>调色写会话 · 建档写目录</div>
        <div>模型调用走你的 API</div>
        <button class="theme-btn" data-act="theme">主题：${themeLabel()}</button>
      </div>
    </aside>
    <main class="main">${content}</main>
  </div>`;
}

function fatal(message) {
  $app.innerHTML = shell(state.route, `<div class="banner bad"><div><div class="b-title">加载失败</div>${esc(message)}</div></div>
    <button class="btn" onclick="location.reload()">重新载入</button>`);
}

function pageHead(title, sub, actions = "") {
  return `<div class="page-head">
    <div><h1>${esc(title)}</h1><div class="sub">${sub}</div></div>
    <div class="actions">${actions}</div>
  </div>`;
}

/* ------------------------------ 总览 ------------------------------ */

async function routeOverview() {
  state.route = "/overview";
  if (!state.overview) state.overview = await api("/api/overview");
  const data = state.overview;
  const s = data.sessions || {};
  const statuses = s.statuses || {};
  const packages = data.packages || [];
  const plugin = data.plugin || {};
  const cap = plugin.capabilities || {};

  const content = `
    ${pageHead("总览", `${esc(data.sessions_root || "")}`, `<button class="btn" data-act="refresh-overview">刷新</button>`)}
    <div class="banner">
      <div>
        <div class="b-title">浏览只读 · 写操作显式</div>
        浏览会话与指纹包不会写入；「调色」会写会话目录并驱动 Lightroom，「建档」会写你指定的目录。模型只用你在设置里配置的接口。
      </div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">会话总数</div><div class="value">${s.total ?? 0}</div><div class="hint">${s.with_rounds ?? 0} 个有轮次</div></div>
      <div class="stat"><div class="label">已导出成片</div><div class="value">${s.with_final ?? 0}</div><div class="hint">final.jpg 存在</div></div>
      <div class="stat"><div class="label">失败会话</div><div class="value">${statuses.failed ?? 0}</div><div class="hint">可点开看错误阶段</div></div>
      <div class="stat"><div class="label">指纹包</div><div class="value">${packages.length}</div><div class="hint">${packages.filter((p) => p.status === "draft").length} 个 draft</div></div>
    </div>

    <div class="section">
      <div class="card-head"><h2>最近会话 <span class="count">${(data.recent || []).length}</span></h2><a class="btn ghost small" href="#/sessions">全部会话</a></div>
      ${(data.recent || []).length ? `<div class="session-grid">${data.recent.map(sessionCard).join("")}</div>` : `<div class="empty"><b>还没有会话</b>检查设置里的会话根目录。</div>`}
    </div>

    <div class="section grid-2">
      <section class="card">
        <div class="card-head"><h2>指纹包</h2><a class="btn ghost small" href="#/packages">管理</a></div>
        ${packages.length ? `<table class="table"><tbody>${packages.map((p) => `
          <tr onclick="location.hash='#/packages'">
            <td class="name" style="max-width:190px"><div class="truncate" title="${esc(p.name)}">${esc(p.name)}</div></td>
            <td>${statusPill(p.status)}</td>
            <td class="mono">${esc((p.package_id || "").slice(0, 18))}</td>
            <td class="faint nowrap">${(p.buckets || []).length} 桶</td>
          </tr>`).join("")}</tbody></table>` : `<div class="empty">没有发现指纹包</div>`}
      </section>
      <section class="card">
        <h2>环境</h2>
        <div class="kv"><span class="k">会话根目录</span><span class="v mono break">${esc(data.sessions_root || "")}</span></div>
        <div class="kv"><span class="k">LR 插件</span><span class="v">${cap.plugin_version ? esc(cap.plugin_version) : "未读取到能力文件"}</span></div>
        <div class="kv"><span class="k">插件最近心跳</span><span class="v">${age(plugin.last_seen_s)}</span></div>
        <div class="kv"><span class="k">队列目录</span><span class="v ${plugin.queue_exists ? "" : "faint"}">${plugin.queue_exists ? "存在" : "不存在"}</span></div>
        <div class="divider"></div>
        <div class="small faint">P0 不判断 LR 是否正在运行，也不占用队列；心跳只作参考。</div>
      </section>
    </div>`;
  $app.innerHTML = shell("/overview", content);
}

function sessionCard(item) {
  const [, kind] = STATUS[item.status] || STATUS.unknown;
  return `<a class="session-card" href="#/session/${encodeURIComponent(item.id)}">
    <div class="thumb-wrap">${item.thumb ? `<img src="${media(item.thumb, 520)}" alt="">` : ""}</div>
    <div class="body">
      <div class="name">${esc(item.photo_name)}</div>
      <div class="meta">
        <span>${esc(fmtTime(item.created_at))}</span>
        <span>${item.rounds_used}/${item.max_rounds ?? "?"} 轮</span>
        ${item.best_round ? `<span>最佳 r${String(item.best_round).padStart(2, "0")}</span>` : ""}
      </div>
      <div style="margin-top:8px;display:flex;gap:6px;align-items:center">
        ${pill(STATUS[item.status]?.[0] || "未知", kind)}
        ${item.stop_reason ? `<span class="faint small">${esc(STOP[item.stop_reason] || item.stop_reason)}</span>` : ""}
      </div>
    </div>
  </a>`;
}

/* ------------------------------ 会话列表 ------------------------------ */

async function routeSessions() {
  state.route = "/sessions";
  if (!state.sessions) state.sessions = await api("/api/sessions");
  const content = `
    ${pageHead("会话", `共 ${state.sessions.total} 个，按创建时间倒序`, `<button class="btn" data-act="refresh-sessions">刷新</button>`)}
    <div class="toolbar">
      <input class="input" id="q" placeholder="按照片名 / 会话 ID 搜索" value="${esc(state.filters.q)}">
      <select class="select" id="status-filter">
        ${["all", "completed", "failed", "initialized", "applying"].map((key) => `<option value="${key}" ${state.filters.status === key ? "selected" : ""}>${key === "all" ? "全部状态" : STATUS[key]?.[0] || key}</option>`).join("")}
      </select>
      <span class="spacer"></span>
      <span class="faint small" id="sessions-count"></span>
    </div>
    <div class="card" style="padding:6px 10px">
      <table class="table">
        <thead><tr><th style="width:64px">预览</th><th>照片</th><th>状态</th><th>轮次</th><th>最佳</th><th>停止原因</th><th>指纹包</th><th>时间</th></tr></thead>
        <tbody id="sessions-body"></tbody>
      </table>
    </div>`;
  $app.innerHTML = shell("/sessions", content);
  renderSessionRows();
}

function filteredSessions() {
  const items = state.sessions?.items || [];
  const q = state.filters.q.trim().toLowerCase();
  return items.filter((item) => {
    if (state.filters.status !== "all" && item.status !== state.filters.status) return false;
    if (!q) return true;
    return `${item.photo_name} ${item.id} ${item.fingerprint_id || ""}`.toLowerCase().includes(q);
  });
}

function renderSessionRows() {
  const body = document.getElementById("sessions-body");
  if (!body) return;
  const items = filteredSessions();
  const count = document.getElementById("sessions-count");
  if (count) count.textContent = `${items.length} / ${state.sessions?.total ?? 0}`;
  body.innerHTML = items.length
    ? items.map((item) => `<tr data-act="open-session" data-id="${esc(item.id)}">
        <td>${item.thumb ? `<img class="thumb-mini" src="${media(item.thumb, 160)}" alt="">` : `<div class="thumb-empty"></div>`}</td>
        <td><div class="name">${esc(item.photo_name)}</div><div class="mono faint">${esc(item.id)}</div></td>
        <td>${statusPill(item.status)}</td>
        <td class="nowrap">${item.rounds_used} / ${item.max_rounds ?? "?"}</td>
        <td class="nowrap">${item.best_round ? `r${String(item.best_round).padStart(2, "0")}` : "—"}</td>
        <td class="nowrap">${item.stop_reason ? esc(STOP[item.stop_reason] || item.stop_reason) : "—"}</td>
        <td class="mono">${esc((item.fingerprint_id || "").slice(0, 14))}</td>
        <td class="nowrap">${esc(fmtTime(item.created_at))}</td>
      </tr>`).join("")
    : `<tr><td colspan="8"><div class="empty">没有匹配的会话</div></td></tr>`;
}

/* ------------------------------ 会话详情 ------------------------------ */

async function routeSession(sid, roundParam = null) {
  state.route = "/session";
  clearTimeout(sessionLiveTimer);
  $app.innerHTML = shell("/sessions", `<div class="empty">正在载入 ${esc(sid)}…</div>`);
  let detail = null;
  let lastError = null;
  const attempts = state.pendingSession === sid ? 10 : 1;
  for (let index = 0; index < attempts; index += 1) {
    try {
      detail = await api(`/api/sessions/${encodeURIComponent(sid)}`);
      break;
    } catch (error) {
      lastError = error;
      if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (!detail) {
    let extra = "";
    try {
      const run = await api(`/api/decode/runs/${encodeURIComponent(sid)}`);
      if (run.run?.error) extra = run.run.error;
    } catch {
      extra = "";
    }
    fatal(extra || lastError?.message || "会话不存在");
    return;
  }
  state.pendingSession = null;
  state.detail = detail;
  state.roundData = null;
  const rounds = detail.rounds || [];
  const best = detail.best_round || (rounds.length ? rounds[rounds.length - 1].round : 0);
  const wanted = Number(roundParam);
  const picked = rounds.some((item) => item.round === wanted) ? wanted : best || 0;
  state.pick = picked;
  state.compare = {
    a: "original",
    b: picked ? `r${picked}` : "original",
    pos: 50,
  };
  renderSession();
  if (state.pick) loadRound(sid, state.pick);
  scheduleSessionLive();
}

function scheduleSessionLive() {
  clearTimeout(sessionLiveTimer);
  const detail = state.detail;
  if (!detail || !LIVE_STATUSES.has(detail.status)) return;
  sessionLiveTimer = setTimeout(async () => {
    try {
      const next = await api(`/api/sessions/${encodeURIComponent(detail.id)}`);
      if (!state.detail || state.detail.id !== detail.id) return;
      if (next.updated_at !== state.detail.updated_at || next.status !== state.detail.status) {
        const pick = state.pick;
        state.detail = next;
        if (!(next.rounds || []).some((item) => item.round === pick)) {
          const rounds = next.rounds || [];
          state.pick = next.best_round || (rounds.length ? rounds[rounds.length - 1].round : 0);
        }
        state.roundData = null;
        renderSession();
        if (state.pick) loadRound(next.id, state.pick);
      }
    } catch {
      /* 会话目录还没建立时忽略，下一轮再试 */
    }
    scheduleSessionLive();
  }, 2500);
}

function imageEntries(detail) {
  const items = [];
  if (detail.baseline?.preview) items.push({ key: "original", label: "原图", path: detail.baseline.preview });
  for (const round of detail.rounds || []) {
    if (round.preview) {
      items.push({
        key: `r${round.round}`,
        label: `r${String(round.round).padStart(2, "0")}`,
        path: round.preview,
        round: round.round,
        best: round.is_best,
      });
    }
  }
  if (detail.final?.path) items.push({ key: "final", label: "final", path: detail.final.path });
  return items;
}

function entryOf(detail, key) {
  return imageEntries(detail).find((item) => item.key === key) || null;
}

function renderSession() {
  const detail = state.detail;
  if (!detail) return;
  const entries = imageEntries(detail);
  const a = entryOf(detail, state.compare.a);
  const b = entryOf(detail, state.compare.b);
  const sceneDecision = detail.scene?.decision || {};
  const FALLBACK = {
    bucket_not_in_package: "桶不在包内",
    other_label: "判为 other",
    associate_only: "仅 associate 级",
    not_reliable: "判定不可靠",
  };
  const final = detail.final?.path;
  const reportHref = typeof window.__COLORUI_MOCK__ === "function" && detail.root
    ? `file:///${String(detail.root).replace(/\\/g, "/")}/decode_report.json`
    : `/api/sessions/${encodeURIComponent(detail.id)}/report`;
  const hasError = (detail.errors || []).length > 0;
  const error = hasError ? detail.errors[0] : null;

  const compare = entries.length
    ? `<div class="compare" id="compare">
        ${a ? `<div class="layer"><img src="${media(a.path, 1800)}" alt="${esc(a.label)}"></div>` : `<div class="compare-empty">没有原图预览</div>`}
        ${b ? `<div class="layer" id="over" style="clip-path: inset(0 0 0 ${state.compare.pos}%)"><img src="${media(b.path, 1800)}" alt="${esc(b.label)}"></div>` : ""}
        <input class="range" id="cmp-range" type="range" min="0" max="100" value="${state.compare.pos}" step="0.5" aria-label="对比位置">
        <div class="handle" id="cmp-handle" style="left:${state.compare.pos}%"></div>
        <span class="tag left">${esc(a?.label || "A")}</span>
        <span class="tag right">${esc(b?.label || "B")}</span>
      </div>`
    : `<div class="compare-empty">这个会话没有生成预览图${error ? `<br>${esc(error.message)}` : ""}</div>`;

  const selectA = `<select data-act="set-a">${entries.map((item) => `<option value="${item.key}" ${state.compare.a === item.key ? "selected" : ""}>${esc(item.label)}</option>`).join("")}</select>`;
  const selectB = `<select data-act="set-b">${entries.map((item) => `<option value="${item.key}" ${state.compare.b === item.key ? "selected" : ""}>${esc(item.label)}</option>`).join("")}</select>`;

  const content = `
    <div class="crumbs"><a href="#/sessions">会话</a> / ${esc(detail.id)}</div>
    ${pageHead(detail.photo_name, `${esc(detail.id)} · ${esc(fmtTime(detail.created_at))} · ${esc(fmtDuration(detail.duration_s))}`, `
      ${statusPill(detail.status)}
      ${LIVE_STATUSES.has(detail.status) ? `<span class="pill info"><span class="spinner" style="width:10px;height:10px"></span> 运行中</span>` : ""}
      ${final ? `<a class="btn primary" href="${fileUrl(final)}" download="${esc(detail.photo_name.replace(/\.[^.]+$/, ""))}_final.jpg">下载成片</a>` : ""}
      <a class="btn" href="${reportHref}">下载报告</a>
      <button class="btn" data-act="reload-session">刷新</button>
    `)}
    ${error ? `<div class="banner bad"><div><div class="b-title">${esc(error.code || "会话错误")} · ${esc(error.stage || "")}</div>${esc(error.message || "")}${error.hint ? `<div class="small">${esc(error.hint)}</div>` : ""}</div></div>` : ""}

    <div class="workbench">
      <aside class="card rail">
        ${detail.baseline?.preview ? `<img class="photo-hero" src="${media(detail.baseline.preview, 640)}" alt="">` : `<div class="photo-hero empty">无预览</div>`}
        <div style="margin-top:10px;font-size:13px;font-weight:500" class="break">${esc(detail.photo_name)}</div>
        <div class="faint small break">${esc(detail.photo || "")}</div>
        <div class="divider"></div>
        <div class="kv"><span class="k">场景桶</span><span class="v mono">${esc(sceneDecision.bucket_id || (sceneDecision.fallback === "global" ? "全局回退" : "—"))}</span></div>
        <div class="kv"><span class="k">判定等级</span><span class="v">${esc(sceneDecision.level || "—")}</span></div>
        ${sceneDecision.fallback === "global" ? `<div class="kv"><span class="k">回退原因</span><span class="v">${esc(FALLBACK[sceneDecision.fallback_reason] || sceneDecision.fallback_reason || "不可靠")}</span></div>` : ""}
        <div class="kv"><span class="k">轮次</span><span class="v">${detail.rounds_used} / ${detail.max_rounds ?? "?"}</span></div>
        <div class="kv"><span class="k">最佳轮</span><span class="v">${detail.best_round ? `r${String(detail.best_round).padStart(2, "0")}` : "—"}</span></div>
        <div class="kv"><span class="k">停止原因</span><span class="v">${esc(STOP[detail.stop_reason] || detail.stop_reason || "—")}</span></div>
        <div class="kv"><span class="k">风格强度</span><span class="v">${detail.style_strength ?? "—"}</span></div>
        <div class="divider"></div>
        <div class="kv"><span class="k">指纹</span><span class="v mono">${esc((detail.fingerprint_id || "—").slice(0, 18))}</span></div>
        <div class="kv"><span class="k">包状态</span><span class="v">${statusPill(detail.package_status || "unknown")}${detail.application_ready ? "" : ' <span class="pill warn">pilot</span>'}</span></div>
        ${detail.brief?.user_intent || detail.intent ? `<div class="divider"></div><div class="faint small">意图</div><div class="small">${esc(detail.brief?.user_intent || detail.intent)}</div>` : ""}
      </aside>

      <div class="stage-col">
        <section class="card stage">
          <div class="card-head">
            <h2>轮次对比</h2>
            ${detail.best_round ? `<span class="pill ok">最佳 r${String(detail.best_round).padStart(2, "0")}</span>` : ""}
            <span class="right">${esc(IMPROVEMENT[(detail.rounds || []).find((x) => x.round === state.pick)?.improvement] || "")}</span>
          </div>
          ${stepper(detail)}
          ${compare}
          ${entries.length ? `<div class="pickers">
            <label>A ${selectA}</label>
            <label>B ${selectB}</label>
            <span class="faint small">拖动图片上的滑杆对比；点下方胶片切换轮次。</span>
          </div>` : ""}
          <div class="filmstrip">${filmstrip(detail, entries)}</div>
        </section>

        <div class="grid-2">
          ${sceneCard(detail)}
          ${briefCard(detail)}
        </div>
        ${infoCard(detail)}
      </div>

      <aside class="card evidence">
        <div id="evidence-body">${evidenceSlot(detail)}</div>
      </aside>
    </div>`;
  $app.innerHTML = shell("/sessions", content);
  bindCompare();
}

function stepper(detail) {
  const rounds = detail.rounds || [];
  const steps = [
    { label: "场景", done: Boolean(detail.scene?.decision?.bucket_id || detail.scene?.observation?.primary_candidates?.length) },
    { label: "简报", done: Boolean(detail.brief) },
  ];
  for (const round of rounds) {
    steps.push({
      label: `r${String(round.round).padStart(2, "0")}`,
      done: round.ok,
      best: round.is_best,
      current: round.round === state.pick,
    });
  }
  steps.push({ label: "导出", done: Boolean(detail.final?.path) });
  if (!rounds.length) {
    const next = steps.findIndex((step) => !step.done);
    const fallback = next === -1 ? steps.length - 2 : next;
    if (steps[fallback]) steps[fallback].current = true;
  }
  return `<div class="stepper">${steps.map((step, index) => `
    ${index ? `<span class="step-line"></span>` : ""}
    <span class="step ${step.done ? "done" : ""} ${step.current ? "current" : ""} ${step.best ? "best" : ""}"><span class="dot"></span>${esc(step.label)}</span>
  `).join("")}</div>`;
}

function filmstrip(detail, entries) {
  return entries.map((entry) => {
    const round = (detail.rounds || []).find((item) => item.round === entry.round);
    const active = entry.key === (state.pick ? `r${state.pick}` : "original");
    return `<button class="film ${active ? "active" : ""}" data-act="pick" data-key="${entry.key}" data-round="${entry.round ?? -1}" title="${esc(entry.label)}">
      <img class="im" src="${media(entry.path, 220)}" alt="">
      <span class="cap"><span>${esc(entry.label)}</span>${round?.is_best ? `<span class="best">最佳</span>` : round ? `<span>${esc(IMPROVEMENT[round.improvement] || "")}</span>` : ""}</span>
    </button>`;
  }).join("");
}

function evidenceSlot(detail) {
  if (!state.pick) return baselineEvidenceHtml(detail);
  if (state.roundData && state.roundData.round === state.pick) return evidenceHtml(state.roundData);
  return `<div class="empty">正在读取第 ${state.pick} 轮…</div>`;
}

function baselineEvidenceHtml(detail) {
  return `
    <div class="card-head"><h2>原图基线</h2>${pill("r00", "info")}</div>
    <div class="kv"><span class="k">settings 字段</span><span class="v">${detail.baseline?.settings_count ?? "—"}</span></div>
    <div class="kv"><span class="k">快照完整</span><span class="v">${detail.baseline?.complete === false ? "否" : "是"}</span></div>
    <div class="kv"><span class="k">采集时间</span><span class="v">${esc(fmtTime(detail.baseline?.captured_at))}</span></div>
    <div class="divider"></div>
    <div class="small faint">settings_hash</div>
    <div class="mono small break">${esc(detail.baseline?.settings_hash || "—")}</div>
    <div class="divider"></div>
    <div class="small faint">原图是进入解码前的基线预览；若它不是相机原始未调状态，会话会在创作简报的“不确定”里说明。</div>`;
}

function bindCompare() {
  const range = document.getElementById("cmp-range");
  if (!range) return;
  range.addEventListener("input", (event) => {
    const value = Number(event.target.value);
    state.compare.pos = value;
    const over = document.getElementById("over");
    const handle = document.getElementById("cmp-handle");
    if (over) over.style.clipPath = `inset(0 0 0 ${value}%)`;
    if (handle) handle.style.left = `${value}%`;
  });
}

async function loadRound(sid, number) {
  const box = document.getElementById("evidence-body");
  if (box) box.innerHTML = `<div class="empty"><span class="spinner"></span> 读取第 ${number} 轮…</div>`;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(sid)}/rounds/${number}`);
    if (state.pick !== number) return;
    state.roundData = data;
    if (box) box.innerHTML = evidenceHtml(data);
  } catch (error) {
    if (box) box.innerHTML = `<div class="banner bad">${esc(error.message)}</div>`;
  }
}

function evidenceHtml(round) {
  const ledger = round.ledger || { entries: [], rejected: [] };
  const entries = ledger.entries || [];
  const rejected = ledger.rejected || [];
  const evaluation = round.evaluation || {};
  const metrics = round.metrics || {};

  const changed = entries.filter((item) => item.written !== item.intent);
  const rows = entries.map((item) => {
    const diff = item.written !== item.intent;
    const why = [EVIDENCE[item.evidence_level] || item.evidence_level, item.reason].filter(Boolean).join(" · ");
    return `<tr class="${diff ? "changed" : ""}">
      <td class="key"><span class="kname" title="${esc(item.sdk || item.given_key)}">${esc(item.sdk || item.given_key)}</span>${why ? `<span class="why">${esc(why)}</span>` : ""}</td>
      <td class="num">${esc(item.intent ?? "—")}</td>
      <td class="num">${esc(item.written ?? "—")}</td>
    </tr>`;
  }).join("");

  return `
    <div class="card-head">
      <h2>第 ${round.round} 轮</h2>
      ${round.ok ? pill("已完成", "ok") : pill("失败", "bad")}
    </div>
    ${round.error ? `<div class="banner bad" style="margin-bottom:10px">${esc(round.error)}</div>` : ""}
    <div class="kv"><span class="k">调整项</span><span class="v">${entries.length} 项${changed.length ? ` · ${changed.length} 项与意图不同` : ""}</span></div>
    <div class="kv"><span class="k">被拒</span><span class="v">${rejected.length} 项</span></div>
    <div class="kv"><span class="k">改善判定</span><span class="v">${esc(IMPROVEMENT[evaluation.improvement] || evaluation.improvement || "—")}</span></div>

    ${rejected.length ? `<div class="banner bad" style="margin:10px 0 0">${rejected.map((item) => `<div><b>${esc(item.given_key)}</b> · ${esc(item.message || item.code)}</div>`).join("")}</div>` : ""}

    <div class="divider"></div>
    <div class="small faint" style="margin-bottom:6px">写入台账 · 意图 / 写入值</div>
    <table class="ledger">
      <colgroup><col style="width:62%"><col style="width:19%"><col style="width:19%"></colgroup>
      <thead><tr><th>字段 / 依据</th><th class="num">意图</th><th class="num">写入</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="3" class="faint">没有台账记录</td></tr>`}</tbody>
    </table>

    <div class="divider"></div>
    <div class="small faint" style="margin-bottom:6px">评价</div>
    <div class="verdict-grid">
      ${Object.entries(VERDICT_LABEL).map(([key, label]) => {
        const verdict = roundVeridct(evaluation, key);
        return `<div class="verdict ${esc(verdict)}"><div class="k">${label}</div><div class="v">${esc(VERDICT[verdict] || verdict || "—")}</div></div>`;
      }).join("")}
    </div>
    ${(evaluation.evidence || []).length ? `<ul class="list" style="margin-top:8px">${evaluation.evidence.map((item) => `<li><span class="faint">${esc(item.anchor)}</span> · ${esc(item.observation)}</li>`).join("")}</ul>` : ""}

    <div class="divider"></div>
    <div class="small faint" style="margin-bottom:6px">指标</div>
    ${metricRow("高光截断", pct(metrics.clip_high_ratio, 2), Math.min(1, (metrics.clip_high_ratio || 0) * 20), "clip")}
    ${metricRow("暗部截断", pct(metrics.clip_low_ratio, 1), Math.min(1, metrics.clip_low_ratio || 0), "clip")}
    ${metricRow("中位亮度", num(metrics.luma?.p50, 3), Math.min(1, (metrics.luma?.p50 || 0) * 2), "luma")}
    ${metricRow("与基线相关", num(metrics.vs_baseline?.luma_corr, 3), Math.min(1, metrics.vs_baseline?.luma_corr || 0), "corr")}
    ${metricRow("平均亮度变化", num(metrics.vs_baseline?.delta_mean, 3), Math.min(1, Math.abs(metrics.vs_baseline?.delta_mean || 0) * 5), "delta")}

    ${(round.plan?.expected_effects || []).length ? `<details><summary>本轮预期效果</summary><ul class="list">${round.plan.expected_effects.map((text) => `<li>${esc(text)}</li>`).join("")}</ul></details>` : ""}
    ${(round.files || []).length ? `<details><summary>产物文件 ${round.files.length}</summary><div class="small faint mono">${round.files.map((file) => `${esc(file.name)} · ${fmtBytes(file.bytes)}`).join("<br>")}</div></details>` : ""}
  `;
}

function roundVeridct(evaluation, key) {
  const map = {
    style: evaluation.style_alignment,
    branch: evaluation.branch_alignment,
    technical: evaluation.technical_quality,
    content: evaluation.content_preservation,
  };
  return (map[key] || {}).verdict || "unknown";
}

function metricRow(label, value, ratio, key) {
  const width = Math.max(0, Math.min(1, Number(ratio) || 0)) * 100;
  return `<div class="metric-row" data-metric="${key}"><span class="k">${esc(label)}</span><span class="meter"><span style="width:${width.toFixed(1)}%"></span></span><span class="v">${esc(value)}</span></div>`;
}

function sceneCard(detail) {
  const scene = detail.scene || {};
  const observation = scene.observation || {};
  const decision = scene.decision || {};
  const candidates = observation.primary_candidates || [];
  return `<section class="card">
    <h2>场景判断</h2>
    ${candidates.length ? candidates.map((item) => `
      <div class="metric-row" style="grid-template-columns:104px 1fr 44px">
        <span class="k mono">${esc(item.label)}</span>
        <span class="meter"><span style="width:${(Number(item.score || 0) * 100).toFixed(1)}%"></span></span>
        <span class="v">${num(item.score, 2)}</span>
      </div>`).join("") : `<div class="faint small">没有场景观察</div>`}
    <div class="divider"></div>
    <div class="field-row"><div class="k">判定</div><div class="v"><span class="mono">${esc(decision.level || "—")}</span>${decision.reason ? ` · ${esc(decision.reason)}` : ""}${decision.margin != null ? ` · margin ${num(decision.margin, 2)}` : ""}</div></div>
    <div class="field-row"><div class="k">光照</div><div class="v">${esc(observation.lighting || "—")}</div></div>
    <div class="field-row"><div class="k">亮度${observation.backlit ? " · 逆光" : ""}</div><div class="v">${esc(observation.brightness || "—")}</div></div>
    ${observation.notes ? `<div class="field-row"><div class="k">备注</div><div class="v muted">${esc(observation.notes)}</div></div>` : ""}
  </section>`;
}

function briefCard(detail) {
  const brief = detail.brief;
  if (!brief) return `<section class="card"><h2>创作简报</h2><div class="faint small">该会话没有 creative_brief.json</div></section>`;
  const block = (title, items) => items?.length ? `<div class="small faint" style="margin-top:10px">${title}</div><ul class="list">${items.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : "";
  return `<section class="card">
    <h2>创作简报</h2>
    ${brief.branch_rationale ? `<div class="small muted">${esc(brief.branch_rationale)}</div>` : ""}
    ${block("保留", brief.preserve)}
    ${block("目标", brief.goals)}
    ${block("避免", brief.avoid)}
    ${block("不确定", brief.uncertainties)}
    ${(brief.references || []).length ? `<details><summary>参数参考 ${brief.references.length}</summary>
      <div class="small mono faint">${brief.references.map((ref) => `${esc(ref.key)} · ${esc(ref.value)}${esc(ref.unit || "")} · ${esc(EVIDENCE[ref.evidence_level] || ref.evidence_level || "")}`).join("<br>")}</div>
    </details>` : ""}
  </section>`;
}

function infoCard(detail) {
  const report = detail.report;
  return `<section class="card">
    <h2>会话信息</h2>
    <div class="kv"><span class="k">创建</span><span class="v">${esc(fmtTime(detail.created_at))}</span></div>
    <div class="kv"><span class="k">更新</span><span class="v">${esc(fmtTime(detail.updated_at))}</span></div>
    <div class="kv"><span class="k">耗时</span><span class="v">${esc(fmtDuration(detail.duration_s))}</span></div>
    <div class="kv"><span class="k">基线字段</span><span class="v">${detail.baseline?.settings_count ?? "—"} 项${detail.baseline?.complete === false ? " · 快照不完整" : ""}</span></div>
    <div class="divider"></div>
    ${report ? `
      <div class="kv"><span class="k">报告</span><span class="v">${report.ok ? pill("有效", "ok") : pill("含错误", "bad")}</span></div>
      <div class="kv"><span class="k">pilot_only</span><span class="v">${report.pilot_only ? "是" : "否"}</span></div>
      <div class="kv"><span class="k">application_ready</span><span class="v">${report.application_ready ? "是" : "否"}</span></div>
    ` : `<div class="faint small">没有 decode_report.json</div>`}
    ${detail.final?.settings_hash ? `<div class="divider"></div><div class="faint small">成片 settings_hash</div><div class="mono small break">${esc(detail.final.settings_hash)}</div>` : ""}
    ${(detail.warnings || []).length ? `<details><summary>提示与警告 ${detail.warnings.length}</summary><ul class="list">${detail.warnings.map((text) => `<li>${esc(text)}</li>`).join("")}</ul></details>` : ""}
  </section>`;
}

/* ------------------------------ 指纹包 ------------------------------ */

async function routePackages() {
  state.route = "/packages";
  if (!state.settings) state.settings = await api("/api/settings");
  if (!state.packages) state.packages = await api("/api/packages");
  const items = state.packages.items || [];
  const content = `
    ${pageHead("指纹包", `发现 ${items.length} 个，展示包元信息与桶分布`, `<button class="btn" data-act="refresh-packages">刷新</button>`)}
    <div class="banner">
      <div>本页只展示元信息，不修改包内文件；draft / application_ready=false 的包一律标注为 pilot。</div>
    </div>
    <section class="card" style="margin-bottom:12px">
      <div class="card-head"><h2>包根目录</h2><span class="right faint small">每行一个</span></div>
      <textarea class="textarea" id="pkg-roots" rows="3">${esc(((state.settings || {}).package_roots || []).join("\n"))}</textarea>
      <div class="help">会向下扫描两层，找到含 package_manifest.json 的目录。</div>
      <div class="form-actions">
        <button class="btn primary" data-act="save-package-roots">保存并刷新</button>
        <span class="form-msg" id="pkg-roots-msg"></span>
      </div>
    </section>
    ${items.length ? `<div class="pkg-grid">${items.map(packageCard).join("")}</div>` : `<div class="empty"><b>没有发现指纹包</b>检查上方的包根目录。</div>`}`;
  $app.innerHTML = shell("/packages", content);
}

function packageCard(pkg) {
  return `<section class="card">
    <div class="pkg-head">
      <div style="min-width:0;flex:1">
        <div class="pkg-name truncate">${esc(pkg.name)}</div>
        <div class="pkg-path mono">${esc(pkg.path)}</div>
      </div>
      ${statusPill(pkg.status)}
      ${pkg.application_ready ? pill("可应用", "ok") : pill("pilot", "warn")}
    </div>
    <div class="divider"></div>
    <div class="kv"><span class="k">包 ID</span><span class="v mono">${esc(pkg.package_id || "—")}</span></div>
    <div class="kv"><span class="k">指纹 ID</span><span class="v mono">${esc(pkg.fingerprint_id || "—")}</span></div>
    <div class="kv"><span class="k">文件</span><span class="v">${pkg.file_count} 个 · schema ${esc(pkg.schema_version || "—")}</span></div>
    <div class="kv"><span class="k">创建</span><span class="v">${esc(fmtTime(pkg.created_at))}</span></div>
    ${pkg.submitted_images ? `<div class="kv"><span class="k">来源图片</span><span class="v">${pkg.submitted_images} 张 · 全局参数 ${pkg.global_parameters ?? "—"}</span></div>` : ""}
    <div class="bucket-chips">${(pkg.buckets || []).map((bucket) => `<span class="chip">${esc(bucket.id)} · ${bucket.n_core ?? "?"} 张${bucket.bucket_status ? ` · ${esc(bucket.bucket_status)}` : ""}${bucket.id === "small_sample" ? " · pilot" : ""}</span>`).join("")}</div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn ghost" data-act="copy" data-text="${esc(pkg.path)}">复制路径</button>
    </div>
  </section>`;
}

/* ------------------------------ 调色 ------------------------------ */

function packageOf(path) {
  const packages = state.decode.readiness?.packages || [];
  return packages.find((item) => item.path === path) || null;
}

async function routeDecode() {
  state.route = "/decode";
  state.decode.readiness = await api("/api/decode/readiness");
  state.sessions = await api("/api/sessions");
  const readiness = state.decode.readiness;
  const packages = (readiness.packages || []).slice().sort((a, b) => {
    const score = (item) => (String(item.name).startsWith("sample") ? -1000 : 0) + Number(item.submitted_images || 0);
    return score(b) - score(a) || String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  if (!state.decode.package && packages.length) state.decode.package = packages[0].path;
  const d = state.decode;
  const recentPhotos = readiness.recent_photos || [];
  if (!state.decode.photo && recentPhotos.length) state.decode.photo = recentPhotos[0].path;
  const finished = (state.sessions.items || []).filter((item) => item.has_final).slice(0, 6);

  const content = `
    ${pageHead("调色", "把已知指纹包应用到一张新照片：场景判桶 → 创作简报 → 多轮真实渲染反馈 → 选最佳轮导出", `<button class="btn" data-act="dec-refresh">刷新环境</button>`)}
    <div class="decode-hero">
      <section class="card">
        <h2>1 · 选照片</h2>
        <div class="field">
          <label>照片绝对路径</label>
          <input class="input mono" id="dec-photo" data-dfield="photo" list="recent-photos" value="${esc(d.photo)}" placeholder="C:/Photos/IMG_0001.CR3">
          <datalist id="recent-photos">${recentPhotos.map((item) => `<option value="${esc(item.path)}">`).join("")}</datalist>
          <div class="help">必须已在 Lightroom 当前目录中；RAW / JPG 都可以。</div>
        </div>
        ${recentPhotos.length ? `<div class="small faint" style="margin-bottom:6px">最近用过</div><div class="photo-grid">${recentPhotos.slice(0, 6).map((item) => `<button class="photo-chip ${item.path === d.photo ? "active" : ""}" data-act="dec-photo" data-path="${esc(item.path)}" title="${esc(item.path)}">${item.thumb ? `<img src="${media(item.thumb, 220)}" alt="">` : `<span class="noimg">无预览</span>`}<span class="cap">${esc(item.name)}</span></button>`).join("")}</div>` : ""}
      </section>

      <section class="card">
        <h2>2 · 选指纹包</h2>
        ${packages.length ? `<div class="field">
          <label>指纹包</label>
          <select class="select" id="dec-package" data-dfield="package">
            ${packages.map((item) => `<option value="${esc(item.path)}" ${item.path === d.package ? "selected" : ""}>${esc(item.name)} · ${esc(item.status)}</option>`).join("")}
          </select>
        </div>
        <div id="dec-package-info"></div>` : `<div class="empty"><b>没有可用指纹包</b>先去建档页提取，或把已有包加进设置里的包目录。</div>`}
      </section>

      <section class="card">
        <h2>3 · 参数与开始</h2>
        <div class="field">
          <label>意图（可选）</label>
          <input class="input" id="dec-intent" data-dfield="intent" value="${esc(d.intent)}" placeholder="例如：保留天空层次，不要过饱和">
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>轮数</label>
            <select class="select" id="dec-rounds" data-dfield="rounds">
              ${[1, 2, 3, 4, 5].map((value) => `<option value="${value}" ${Number(d.rounds) === value ? "selected" : ""}>${value} 轮</option>`).join("")}
            </select>
            <div class="help">跑满所选轮数，不提前收尾。</div>
          </div>
          <div class="field">
            <label>风格强度 <span id="dec-strength-label">${Number(d.strength).toFixed(2)}</span></label>
            <input type="range" id="dec-strength" data-dfield="strength" min="0" max="1.5" step="0.05" value="${Number(d.strength)}">
          </div>
        </div>
        <div class="readiness">${readinessRows(readiness)}</div>
        <div id="dec-error"></div>
        <button class="big-btn" id="dec-start" data-act="dec-start">开始调色</button>
        <div id="dec-blockers"></div>
        <div class="small faint" id="dec-hint" style="margin-top:8px">需要 Lightroom 打开、插件自动化监听已启动。开始前会先探活一次（最多 20 秒）。</div>
      </section>
    </div>

    <div class="section">
      <div class="card-head"><h2>最近调色 <span class="count">${finished.length}</span></h2><a class="btn ghost small" href="#/sessions">全部会话</a></div>
      ${finished.length ? `<div class="session-grid">${finished.map(sessionCard).join("")}</div>` : `<div class="empty"><b>还没有成品</b>上面选一张照片，跑第一次调色。</div>`}
    </div>`;
  $app.innerHTML = shell("/decode", content);
  updateDecodeUI();
}

function readinessRows(readiness) {
  const lrAge = readiness.lr?.last_seen_s;
  const lrNote = readiness.lr?.ok
    ? `${readiness.lr.plugin_version || "已声明能力"}${lrAge == null ? "" : ` · ${age(lrAge)}`}`
    : "未读到能力文件";
  const lrKind = !readiness.lr?.ok ? "bad" : lrAge > 3600 ? "warn" : "ok";
  const agent = readiness.provider === "workbuddy";
  const rows = [
    agent
      ? ["处理方式", "info", "WorkBuddy Agent"]
      : ["模型接口", readiness.model?.ok ? "ok" : "bad", readiness.model?.ok ? "已配置" : "缺地址 / Key / 模型名"],
    ["LR 插件", lrKind, lrNote],
    ["LR 桥接目录", readiness.mcp_repo?.ok ? "ok" : "bad", readiness.mcp_repo?.ok ? "存在" : "路径不对"],
    ["指纹包", (readiness.packages || []).length > 0 ? "ok" : "bad", `${(readiness.packages || []).length} 个`],
  ];
  return rows.map(([label, kind, note]) => `<div class="row"><span class="k">${esc(label)}</span>${pill(note, kind)}</div>`).join("");
}

function updateDecodeUI() {
  const d = state.decode;
  const pkg = packageOf(d.package);
  const box = document.getElementById("dec-package-info");
  if (box) {
    box.innerHTML = pkg ? `
      <div class="kv"><span class="k">包 ID</span><span class="v mono">${esc(pkg.package_id || "—")}</span></div>
      <div class="kv"><span class="k">状态</span><span class="v">${statusPill(pkg.status)} ${pkg.application_ready ? pill("可应用", "ok") : pill("pilot 先验", "warn")}</span></div>
      <div class="kv"><span class="k">样本</span><span class="v">${pkg.submitted_images ?? "—"} 张 · ${(pkg.buckets || []).length} 桶</span></div>
      <div class="bucket-chips">${(pkg.buckets || []).map((bucket) => `<span class="chip">${esc(bucket.id)} · ${bucket.n_core ?? "?"}</span>`).join("")}</div>
      <div class="small faint mono break" style="margin-top:8px">${esc(pkg.path)}</div>` : `<div class="small faint">未选择指纹包</div>`;
  }
  document.querySelectorAll('[data-act="dec-photo"]').forEach((el) => {
    el.classList.toggle("active", el.dataset.path === d.photo);
  });
  const label = document.getElementById("dec-strength-label");
  if (label) label.textContent = Number(d.strength).toFixed(2);
  const errorBox = document.getElementById("dec-error");
  if (errorBox) errorBox.innerHTML = d.error ? `<div class="banner bad" style="margin:10px 0 0">${esc(d.error)}</div>` : "";
  const button = document.getElementById("dec-start");
  if (button) {
    const readiness = d.readiness || {};
    const agent = readiness.provider === "workbuddy";
    const ready = Boolean((agent || readiness.model?.ok) && readiness.lr?.ok && readiness.mcp_repo?.ok && pkg && d.photo.trim());
    button.disabled = !ready || d.busy;
    button.textContent = d.busy ? "正在探活 Lightroom…" : agent ? "复制调色指令" : "开始调色";
    const blockers = document.getElementById("dec-blockers");
    if (blockers) {
      const missing = [];
      if (!agent && !readiness.model?.ok) missing.push("模型接口");
      if (!readiness.lr?.ok) missing.push("LR 插件");
      if (!readiness.mcp_repo?.ok) missing.push("LR 桥接目录");
      if (!pkg) missing.push("指纹包");
      if (!d.photo.trim()) missing.push("照片路径");
      blockers.innerHTML = !d.busy && missing.length
        ? `<div class="small" style="color:var(--amber);margin-top:6px">还缺：${missing.map(esc).join("、")}</div>`
        : "";
    }
    const hint = document.getElementById("dec-hint");
    if (hint) {
      hint.textContent = agent
        ? "WorkBuddy Agent 模式：按钮会复制一段指令，粘贴到 WorkBuddy 会话里执行；完成后会话出现在下方。"
        : "需要 Lightroom 打开、插件自动化监听已启动。开始前会先探活一次（最多 20 秒）。";
    }
  }
}

async function startDecode() {
  const d = state.decode;
  if (d.readiness?.provider === "workbuddy") {
    await copyText(decodeAgentPrompt(), "已复制调色指令，粘贴到 WorkBuddy 会话");
    return;
  }
  d.error = "";
  d.busy = true;
  updateDecodeUI();
  try {
    const res = await api("/api/decode/start", {
      method: "POST",
      body: {
        photo: d.photo.trim(),
        package: d.package,
        intent: d.intent,
        max_rounds: Number(d.rounds),
        strength: Number(d.strength),
      },
    });
    state.pendingSession = res.session_id;
    toast("已启动，正在建立会话…");
    location.hash = `#/session/${encodeURIComponent(res.session_id)}`;
  } catch (error) {
    d.error = error.message;
    toast(error.message);
  } finally {
    d.busy = false;
    updateDecodeUI();
  }
}

/* ------------------------------ 建档 ------------------------------ */

let buildPollTimer = null;

function stampNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function buildDefaults() {
  const ws = String(state.settings?.workspace || "").replace(/\\/g, "/");
  const stamp = stampNow();
  return {
    pre: `${ws}/预处理输出_ui_${stamp}`,
    build: `${ws}/profile_build/ui_${stamp}`,
    pkg: `${ws}/finger_${stamp}`,
  };
}

function providerMode() {
  return (state.settings?.model?.provider || "api") === "workbuddy";
}

function modelReady() {
  const model = state.settings?.model || {};
  return Boolean(model.endpoint && model.has_key && model.model);
}

function processorReady() {
  return providerMode() || modelReady();
}

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage);
  } catch {
    window.prompt("复制下面的指令，粘贴到 WorkBuddy 会话：", text);
  }
}

function decodeAgentPrompt() {
  const d = state.decode;
  const photo = String(d.photo).replace(/\\/g, "/");
  const pkg = String(d.package).replace(/\\/g, "/");
  return [
    "用 online-decode 给这张照片跑一次个性化调色：",
    `decode_start(photo="${photo}", package="${pkg}", max_rounds=${Number(d.rounds)}, min_rounds=${Number(d.rounds)}, intent="${d.intent || ""}")`,
    "然后循环：decode_next(session_id) → 看图 → decode_submit(session_id, key, response)，直到 done。",
    "最后把 decode_report 的 rounds / best / final 摘要发我。",
  ].join("\n\n");
}

function buildAgentPrompt() {
  const root = state.build.build_root.trim().replace(/\\/g, "/");
  return [
    "这个构建已由界面创建，请直接分析并收口：",
    `profile_tasks(build_root="${root}", limit=3)`,
    "读取每个任务的 prompt_path 与 preview_path，按分析契约生成 JSON，然后用：",
    `profile_submit(build_root="${root}", submissions=[{"image_id": "...", "analysis": {...}}])`,
    "重复取任务/提交，直到 remaining=0；最后：",
    `profile_finalize(build_root="${root}")`,
    "把 counts、coverage 和 warnings 发我。",
  ].join("\n\n");
}

async function routeBuild() {
  state.route = "/build";
  if (!state.settings) state.settings = await api("/api/settings");
  if (!state.build.build_root) {
    const saved = localStorage.getItem("colorui.buildRoot");
    if (saved) state.build.build_root = saved;
  }
  const b = state.build;
  if (!b.out_dir) b.out_dir = buildDefaults().pkg;
  const content = `
    ${pageHead("建档", "从一批成片提取指纹包：预处理 → 逐图分析 → 分桶统计 → 打包", `<button class="btn" data-act="bf-refresh">刷新状态</button>`)}
    ${providerMode() ? `<div class="banner">
      <div>
        <div class="b-title">写操作 · WorkBuddy Agent 模式</div>
        这一步会写入预处理输出、构建目录与包目录；界面不调用模型，分析指令由你复制到 WorkBuddy 执行。
        预处理只支持 jpg / png / tif / webp，RAW 需先导出。
      </div>
    </div>` : `<div class="banner">
      <div>
        <div class="b-title">写操作 · 会调用你配置的模型</div>
        这一步会写入预处理输出、构建目录与包目录；分析阶段使用设置页里的 API 地址与 Key，界面不内置任何 API。
        预处理只支持 jpg / png / tif / webp，RAW 需先导出。
      </div>
    </div>`}
    <div class="settings-grid">
      <div>
        <section class="card">
          <h2>1 · 输入与预处理</h2>
          <div class="field">
            <label>训练集路径（用于构建风格指纹）</label>
            <input class="input mono" data-bfield="input_dir" value="${esc(b.input_dir)}" placeholder="D:/photos/training_set">
          </div>
          <div class="form-actions">
            <button class="btn" data-act="bf-check">检查目录</button>
            <span class="faint small">自动识别：原始训练集 / 已预处理输出</span>
          </div>
          <div id="preflight-box"></div>
          <div id="preprocess-box"></div>
        </section>

        <section class="card" style="margin-top:12px">
          <h2>2 · 构建与分析收口</h2>
          <div class="field">
            <label>构建目录</label>
            <input class="input mono" data-bfield="build_root" value="${esc(b.build_root)}">
            <div class="help">同一目录重复启动会续跑；输入或配置变了请换目录。</div>
          </div>
          <div class="field">
            <label>本次最多处理张数（0 = 全部）</label>
            <input class="input" type="number" min="0" data-bfield="limit" value="${b.limit || 0}">
          </div>
          <div id="model-hint"></div>
          ${providerMode() ? "" : `<div class="field">
            <label>本次最多分析张数（0 = 全部待分析）</label>
            <input class="input" type="number" min="0" data-bfield="max_images" value="${b.max_images || 0}">
          </div>`}
          <div class="form-actions">
            <button class="btn primary" data-act="bf-run" id="bf-run">开始构建并分析</button>
          </div>
          <div id="bf-compose-slot"></div>
          <div class="help" id="build-analyze-help">构建会先建任务；分析完成后自动收口，不需要再点一次。</div>
        </section>

        <section class="card" style="margin-top:12px">
          <h2>3 · 打包</h2>
          <div class="field">
            <label>指纹包输出目录</label>
            <input class="input mono" data-bfield="out_dir" value="${esc(b.out_dir)}">
          </div>
          <label class="small muted" style="display:flex;gap:6px;align-items:center;margin-bottom:10px">
            <input type="checkbox" data-bfield="overwrite" ${b.overwrite ? "checked" : ""}> 覆盖已有包
          </label>
          <div class="form-actions">
            <button class="btn primary" data-act="bf-package" id="bf-package">生成指纹包</button>
          </div>
        </section>
      </div>

      <div>
        <section class="card" id="build-status-card"></section>
        <section class="card" id="job-panel" style="margin-top:12px"></section>
        <section class="card" id="result-panel" style="margin-top:12px"></section>
      </div>
    </div>`;
  $app.innerHTML = shell("/build", content);
  updateBuildPanels();
  if (state.build.build_root) refreshBuildStatus();
}

function updateBuildPanels() {
  const b = state.build;
  const pf = b.preflight;
  const status = b.status;
  const job = b.job;

  const pfBox = document.getElementById("preflight-box");
  if (pfBox) {
    pfBox.innerHTML = pf ? `<div class="verify-box">
      <div style="display:flex;gap:8px;align-items:center">
        ${pill(pf.kind === "preprocessed" ? "预处理输出" : "原始训练集", pf.kind === "preprocessed" ? "ok" : "warn")}
        <span class="faint small">${pf.total} 张</span>
        ${pf.kind === "preprocessed" ? `<span class="faint small">ready ${pf.ready} · error ${pf.error} · skipped ${pf.skipped}</span>` : ""}
      </div>
      ${(pf.samples || []).length ? `<div class="small faint mono" style="margin-top:6px">${pf.samples.map(esc).join(" · ")} …</div>` : ""}
      ${pf.kind === "raw" ? `<div class="small muted" style="margin-top:6px">这是原始训练集目录，需要先预处理。RAW 不直接支持。</div>` : ""}
    </div>` : "";
  }

  const preBox = document.getElementById("preprocess-box");
  if (preBox) {
    preBox.innerHTML = pf && pf.kind === "raw" ? `<div class="divider"></div>
      <div class="field">
        <label>预处理输出目录</label>
        <input class="input mono" data-bfield="output_dir" value="${esc(b.output_dir)}">
      </div>
      <div class="form-actions">
        <button class="btn primary" data-act="bf-preprocess" id="bf-preprocess">开始预处理</button>
        <span class="faint small">输出目录必须为空</span>
      </div>` : "";
  }

  const modelHint = document.getElementById("model-hint");
  if (modelHint) {
    if (providerMode()) {
      modelHint.innerHTML = `<div class="banner" style="margin-bottom:10px"><div>WorkBuddy Agent 模式：点「复制分析指令」，在 WorkBuddy 会话里执行；完成后回本页刷新状态。</div></div>`;
    } else if (modelReady()) {
      modelHint.innerHTML = `<div class="small muted">模型：<span class="mono">${esc(state.settings.model.model)}</span> · ${esc(state.settings.model.endpoint)}</div><div class="divider"></div>`;
    } else {
      modelHint.innerHTML = `<div class="banner" style="margin-bottom:10px"><div>还没有可用的模型接口。去 <a href="#/settings" style="text-decoration:underline">设置</a> 填 API 地址、模型名与 Key；界面不内置任何 API。</div></div>`;
    }
  }

  const statusCard = document.getElementById("build-status-card");
  if (statusCard) {
    if (b.error && !status) {
      statusCard.innerHTML = `<h2>构建状态</h2><div class="banner bad">${esc(b.error)}</div>
        ${b.build_root ? `<div class="small faint mono break">${esc(b.build_root)}</div>` : ""}`;
    } else if (!b.build_root) {
      statusCard.innerHTML = `<h2>构建状态</h2><div class="empty">还没有构建。先检查目录，再启动构建。</div>`;
    } else if (status) {
      const counts = status.counts || {};
      statusCard.innerHTML = `
        ${b.error ? `<div class="banner bad" style="margin-bottom:8px">${esc(b.error)}</div>` : ""}
        <div class="card-head"><h2>构建状态</h2>${status.finalized ? pill("已收口", "ok") : pill("开放中", "info")}</div>
        <div class="small faint mono break">${esc(status.build_id || "")}</div>
        <div class="grid-3" style="gap:8px;margin-top:10px">
          <div class="stat" style="padding:8px 10px"><div class="label">已提交</div><div class="value" style="font-size:20px">${counts.submitted || 0}</div></div>
          <div class="stat" style="padding:8px 10px"><div class="label">待分析</div><div class="value" style="font-size:20px">${counts.pending || 0}</div></div>
          <div class="stat" style="padding:8px 10px"><div class="label">无效</div><div class="value" style="font-size:20px">${counts.invalid || 0}</div></div>
        </div>
        <div style="margin-top:10px">
          <div class="kv"><span class="k">任务总数</span><span class="v">${status.task_count ?? "—"}</span></div>
          <div class="kv"><span class="k">覆盖率</span><span class="v">${status.coverage == null ? "—" : pct(status.coverage)}</span></div>
          ${status.coverage != null ? `<div class="progress" style="margin-top:4px"><span style="width:${(Number(status.coverage) * 100).toFixed(1)}%"></span></div>` : ""}
        </div>
        ${(status.buckets || []).length ? `<div class="bucket-chips">${status.buckets.map((bucket) => `<span class="chip">${esc(bucket.id)} · ${bucket.n_core ?? "?"} ${esc(bucket.bucket_status || "")}</span>`).join("")}</div>` : ""}
        ${status.small_sample ? `<div class="banner" style="margin-top:10px">
          <div>
            <div class="b-title">小样本模式</div>
            全部 ${counts.submitted || 0} 张归入 small_sample 单桶；全局基线只作 pilot 参考，解码时走 global 回退。
          </div>
        </div>` : ""}
        ${status.finalized && (status.buckets || []).length === 0 ? `<div class="banner" style="margin-top:10px">
          <div>
            <div class="b-title">没有形成桶</div>
            当前只有 ${counts.submitted || 0} 张分析；每个桶至少需要 8 张 core，建议 20+。样本不足时补生成档案也只会得到空档案，无法打包。
          </div>
        </div>` : ""}
        ${status.needs_compose ? `
          <div class="banner" style="margin-top:10px">
            <div>
              <div class="b-title">收口完成，但档案未聚合</div>
              缺少 profile.json / global_signature.json，打包会失败。点下面补生成。
            </div>
          </div>
          <div class="form-actions">
            <button class="btn primary" data-act="bf-compose">补生成档案（聚合）</button>
          </div>` : ""}
        ${status.finalized && status.profile_ready ? `<div class="small muted" style="margin-top:8px">已收口；下一步在下方「打包」生成指纹包。</div>` : ""}
        ${providerMode() && status.status === "open" && (counts.pending || 0) > 0 ? `
          <div class="banner" style="margin-top:10px">
            <div>
              <div class="b-title">下一步：交给 WorkBuddy</div>
              本地服务不会直接唤起 WorkBuddy。复制分析收口指令，到 WorkBuddy 会话粘贴；或让当前会话接手。
            </div>
          </div>
          <div class="form-actions">
            <button class="btn primary" data-act="bf-run">复制分析收口指令（${counts.pending} 个待分析）</button>
          </div>` : ""}
        <div class="divider"></div>
        <div class="small faint break mono">${esc(status.build_root || "")}</div>`;
    } else {
      statusCard.innerHTML = `<h2>构建状态</h2><div class="empty">正在读取…</div>`;
    }
  }

  const jobPanel = document.getElementById("job-panel");
  if (jobPanel) {
    if (!job) {
      jobPanel.innerHTML = `<h2>任务</h2><div class="faint small">没有正在运行的后台任务。</div>`;
    } else {
      const running = job.status === "running";
      const total = job.total || 0;
      const percent = total ? Math.min(100, (job.done / total) * 100) : (job.progress || 0) * 100;
      const kindLabel = job.kind === "preprocess" ? "预处理" : "分析";
      jobPanel.innerHTML = `
        <div class="card-head"><h2>${kindLabel}任务</h2>
          ${running ? `<span class="spinner"></span>` : pill(job.status === "done" ? "完成" : job.status === "cancelled" ? "已取消" : "失败", job.status === "done" ? "ok" : job.status === "running" ? "info" : "bad")}
        </div>
        <div class="small muted break">${esc(job.message || "")}</div>
        <div class="progress" style="margin:8px 0 4px"><span style="width:${percent.toFixed(1)}%"></span></div>
        <div class="small faint">${job.done}${total ? ` / ${total}` : ""} · 成功 ${job.ok} · 失败 ${job.failed}</div>
        ${job.error ? `<div class="banner bad" style="margin-top:8px">${esc(job.error)}</div>` : ""}
        ${running && job.kind === "analyze" ? `<div class="form-actions"><button class="btn" data-act="bf-cancel">取消</button><span class="faint small">取消在下一张前生效</span></div>` : ""}
        ${running && job.kind === "preprocess" ? `<div class="faint small">预处理不支持中途取消，完成后会自动回到本页。</div>` : ""}
        <details><summary>日志 ${job.log.length}</summary><pre class="joblog">${esc((job.log || []).join("\n"))}</pre></details>`;
    }
  }

  const resultPanel = document.getElementById("result-panel");
  if (resultPanel) {
    const final = b.final;
    const pkg = b.pkg;
    const buckets = final?.overview?.buckets || status?.buckets || [];
    const warnings = final?.overview?.warnings || status?.warnings || [];
    if (pkg) {
      resultPanel.innerHTML = `
        <h2>指纹包</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${pill(pkg.status || "draft", "warn")}
          <span class="faint small">${pkg.files || 0} 个文件</span>
        </div>
        <div class="kv"><span class="k">包 ID</span><span class="v mono">${esc(pkg.package_id || "—")}</span></div>
        <div class="kv"><span class="k">指纹 ID</span><span class="v mono">${esc(pkg.fingerprint_id || "—")}</span></div>
        <div class="divider"></div>
        <div class="small faint mono break">${esc(pkg.out_dir || "")}</div>
        <div class="form-actions"><a class="btn" href="#/packages">去指纹包页</a></div>`;
    } else if (final || status?.finalized) {
      const coverage = final?.summary?.coverage ?? status?.coverage;
      const finalized = final?.overview?.finalized ?? status?.finalized;
      resultPanel.innerHTML = `
        <h2>收口结果</h2>
        <div class="kv"><span class="k">覆盖率</span><span class="v">${coverage == null ? "—" : pct(coverage)}</span></div>
        <div class="kv"><span class="k">状态</span><span class="v">${finalized ? "已 finalize" : "未完成"}</span></div>
        ${buckets.length ? `<div class="bucket-chips">${buckets.map((bucket) => `<span class="chip">${esc(bucket.id)} · ${bucket.n_core ?? "?"} ${esc(bucket.bucket_status || "")}</span>`).join("")}</div>` : `<div class="small faint">没有形成桶（样本或分析不足）。</div>`}
        ${warnings.length ? `<details open><summary>警告 ${warnings.length}</summary><ul class="list">${warnings.map((text) => `<li>${esc(text)}</li>`).join("")}</ul></details>` : ""}
        <div class="small faint" style="margin-top:8px">仍为 draft / application_ready=false；包只作 pilot 先验。</div>`;
    } else {
      resultPanel.innerHTML = `<h2>结果</h2><div class="faint small">收口后在这里看覆盖率与桶；打包后显示包 ID 与文件数。</div>`;
    }
  }

  const disable = (id, flag) => {
    const el = document.getElementById(id);
    if (el) el.disabled = Boolean(flag);
  };
  const running = job?.status === "running";
  const counts = status?.counts || {};
  const canStart = Boolean(pf && pf.kind === "preprocessed");
  const canContinue = Boolean(status);
  disable("bf-run", running || (!canStart && !canContinue) || !b.build_root.trim() || (!providerMode() && !modelReady()) || Boolean(status?.finalized));
  const runButton = document.getElementById("bf-run");
  if (runButton) {
    runButton.style.display = providerMode() && status && !status.finalized ? "none" : "";
    if (status?.finalized) runButton.textContent = "已收口";
    else if (running) runButton.textContent = "任务进行中…";
    else if (providerMode()) {
      runButton.textContent = status
        ? `复制分析收口指令（${counts.pending || 0} 待分析）`
        : "开始构建并复制指令";
    } else {
      runButton.textContent = status
        ? `继续分析并收口（${counts.pending || 0} 待分析）`
        : "开始构建并分析";
    }
  }
  const composeSlot = document.getElementById("bf-compose-slot");
  if (composeSlot) {
    composeSlot.innerHTML = status?.needs_compose
      ? `<div class="form-actions"><button class="btn primary" data-act="bf-compose">补生成档案（聚合）</button></div>
         <div class="help">构建已收口，但缺 profile.json / global_signature.json。</div>`
      : "";
  }
  const analyzeHelp = document.getElementById("build-analyze-help");
  if (analyzeHelp) {
    analyzeHelp.textContent = providerMode()
      ? "构建会先建任务；复制指令到 WorkBuddy，Agent 用 profile_tasks / profile_submit 作答，最后 profile_finalize 收口。"
      : "点击后自动分析；全部提交后自动收口，不需要再点一次。失败或达到张数上限会停下，可再次继续。";
  }
  disable("bf-package", !(b.final || status?.finalized));
  disable("bf-preprocess", running);
}

async function bfRun(fn) {
  const b = state.build;
  b.error = "";
  try {
    await fn();
  } catch (error) {
    b.error = error.message;
    toast(error.message);
  }
  updateBuildPanels();
}

function syncBuildInputs() {
  document.querySelectorAll("[data-bfield]").forEach((el) => {
    const key = el.dataset.bfield;
    if (el.type === "checkbox") el.checked = Boolean(state.build[key]);
    else el.value = state.build[key] ?? "";
  });
}

async function refreshBuildStatus() {
  const b = state.build;
  const root = String(b.build_root || "").trim();
  if (!root) return;
  try {
    b.status = await api(`/api/build/status?build_root=${encodeURIComponent(root)}`);
    b.error = "";
    localStorage.setItem("colorui.buildRoot", root);
  } catch (error) {
    b.status = null;
    b.error = error.message;
  }
  updateBuildPanels();
}

function pollBuildJob(id, kind) {
  clearInterval(buildPollTimer);
  const tick = async () => {
    try {
      const res = await api(`/api/build/jobs/${encodeURIComponent(id)}`);
      state.build.job = res.job;
      updateBuildPanels();
      if (res.job.status !== "running") {
        clearInterval(buildPollTimer);
        buildPollTimer = null;
        if (kind === "preprocess" && res.job.status === "done") {
          const out = res.job.result?.output_dir;
          if (out) {
            state.build.input_dir = out;
            state.build.output_dir = out;
            state.build.preflight = await api("/api/build/preflight", { method: "POST", body: { input_dir: out } });
            syncBuildInputs();
          }
        }
        await refreshBuildStatus();
        if (kind === "analyze" && state.build.autoFinalize) {
          state.build.autoFinalize = false;
          const status = state.build.status;
          const counts = status?.counts || {};
          if (status && !status.finalized && (counts.pending || 0) === 0 && (counts.submitted || 0) > 0) {
            try {
              const fin = await api("/api/build/finalize", {
                method: "POST",
                body: { build_root: state.build.build_root },
              });
              state.build.final = fin;
              await refreshBuildStatus();
              toast(`分析完成，已自动收口 · 覆盖率 ${fin.summary?.coverage == null ? "—" : pct(fin.summary.coverage)}`);
            } catch (error) {
              state.build.error = error.message;
              toast(error.message);
            }
          } else if ((counts.pending || 0) > 0) {
            state.build.error = `还有 ${counts.pending} 个任务未提交；可再次点击继续`;
          }
          updateBuildPanels();
        }
      }
    } catch (error) {
      clearInterval(buildPollTimer);
      buildPollTimer = null;
      state.build.autoFinalize = false;
      state.build.error = error.message;
      updateBuildPanels();
    }
  };
  tick();
  buildPollTimer = setInterval(tick, 1500);
}

/* ------------------------------ 设置 ------------------------------ */

async function routeSettings() {
  state.route = "/settings";
  if (!state.settings) state.settings = await api("/api/settings");
  if (!state.health) state.health = await api("/api/health");
  const settings = state.settings;
  const provider = settings.model?.provider || "api";
  const checks = state.health.checks || {};
  const plugin = state.health.plugin || {};
  const cap = plugin.capabilities || {};

  const content = `
    ${pageHead("设置", "数据源、处理方式与 API；建档分析和调色共用", "")}
    <div class="settings-grid">
      <div>
        <section class="card" style="margin-bottom:12px">
          <h2>数据源</h2>
          <div class="field">
            <label>会话根目录</label>
            <input class="input mono" id="sessions_root" value="${esc(settings.sessions_root)}">
            <div class="help">默认是 Lightroom 解码会话目录；只读扫描其中的 session.json。</div>
          </div>
          <div class="field">
            <label>算法仓库路径</label>
            <input class="input mono" id="repo_root" value="${esc(settings.repo_root)}">
            <div class="help">建档与调色会复用其中的 offline_profile / online_decode 实现；不改动仓库内容。</div>
          </div>
          <div class="field">
            <label>Lightroom 插件队列目录</label>
            <input class="input mono" id="lr_queue" value="${esc(settings.lr_queue)}">
            <div class="help">只读取 capabilities.json 判断插件版本，界面不写入队列。</div>
          </div>
          <div class="field">
            <label>Lightroom MCP 桥接目录</label>
            <input class="input mono" id="lr_mcp_repo" value="${esc(settings.lr_mcp_repo || "")}">
            <div class="help">指向包含 ai_color_mcp/queue_bridge.py 的目录；调色时用它驱动 LR。</div>
          </div>
          <div class="form-actions">
            <button class="btn primary" data-act="save-settings">保存设置</button>
            <span class="form-msg" id="settings-msg"></span>
          </div>
        </section>

        <section class="card">
          <h2>处理方式与模型 <span class="count">建档与调色共用</span></h2>
          <div class="banner" style="margin-bottom:12px" id="provider-banner">
            <div>不内置任何 API。这里填的地址与密钥保存在本机 <span class="mono">colorui/config.json</span>，只在「建档 → 自动分析」或「调色」由你点击时使用。</div>
          </div>
          <div class="field">
            <label>处理方式</label>
            <div class="seg">
              <label class="seg-item ${provider === "api" ? "active" : ""}">
                <input type="radio" name="model_provider" value="api" ${provider === "api" ? "checked" : ""}>
                <span>外部 API</span>
              </label>
              <label class="seg-item ${provider === "workbuddy" ? "active" : ""}">
                <input type="radio" name="model_provider" value="workbuddy" ${provider === "workbuddy" ? "checked" : ""}>
                <span>WorkBuddy Agent</span>
              </label>
            </div>
            <div class="help" id="provider-help"></div>
          </div>
          <div class="field">
            <label>API 地址（OpenAI 兼容 chat/completions）</label>
            <input class="input mono" id="model_endpoint" value="${esc(settings.model?.endpoint || "")}" placeholder="https://your-endpoint/v1/chat/completions">
          </div>
          <div class="field">
            <label>模型名</label>
            <input class="input mono" id="model_model" value="${esc(settings.model?.model || "")}" placeholder="例如 gpt-4o / qwen-vl-max / 自定义">
          </div>
          <div class="field">
            <label>API Key</label>
            <input class="input mono" id="model_key" type="password" value="" placeholder="${settings.model?.has_key ? `已保存 ${esc(settings.model.key_hint)}，留空不修改` : "未配置"}">
            <div class="help">密钥只保存在本机，不回传前端；接口只回显尾四位。</div>
          </div>
          <div class="form-actions">
            <button class="btn primary" data-act="save-settings">保存设置</button>
            ${settings.model?.has_key ? `<button class="btn ghost" data-act="clear-key">清除密钥</button>` : ""}
          </div>
        </section>
      </div>

      <div>
        <section class="card">
          <h2>环境自检</h2>
          <div class="check-row">
            <span class="name">会话根目录</span>
            ${checks.sessions_root?.ok ? pill("可读", "ok") : pill("不可用", "bad")}
          </div>
          <div class="path mono">${esc(checks.sessions_root?.path || "")} · ${checks.sessions_root?.session_count ?? 0} 个会话</div>
          <div class="check-row">
            <span class="name">算法仓库</span>
            ${checks.repo_root?.ok ? pill("存在", "ok") : pill("缺失", "bad")}
          </div>
          <div class="path mono">${esc(checks.repo_root?.path || "")}</div>
          <div class="check-row">
            <span class="name">LR 桥接目录</span>
            ${checks.lr_mcp_repo?.ok ? pill("存在", "ok") : pill("缺失", "bad")}
          </div>
          <div class="path mono">${esc(checks.lr_mcp_repo?.path || "")}</div>
          <div class="check-row">
            <span class="name">指纹包</span>
            ${checks.packages?.ok ? pill(`${checks.packages.count} 个`, "ok") : pill("未发现", "warn")}
          </div>
          <div class="check-row">
            <span class="name">缩略图</span>
            ${checks.thumbnail?.ok ? pill("可用", "ok") : pill("原图直出", "warn")}
          </div>
          <div class="divider"></div>
          <div class="kv"><span class="k">LR 插件</span><span class="v">${esc(cap.plugin_version || "未读取")}</span></div>
          <div class="kv"><span class="k">能力</span><span class="v small">${esc((cap.capabilities || []).join(" · ") || "—")}</span></div>
          <div class="kv"><span class="k">最近心跳</span><span class="v">${age(plugin.last_seen_s)}</span></div>
          <div class="divider"></div>
          <div class="small faint">Python ${esc(state.health.python || "")}</div>
          <div class="small faint break">配置：${esc(state.health.config_path || "")}</div>
        </section>
      </div>
    </div>`;
  $app.innerHTML = shell("/settings", content);
  updateProviderUI();
}

function updateProviderUI() {
  const checked = document.querySelector('input[name="model_provider"]:checked');
  const provider = checked ? checked.value : "api";
  document.querySelectorAll(".seg-item").forEach((el) => {
    const input = el.querySelector("input");
    el.classList.toggle("active", Boolean(input && input.checked));
  });
  ["model_endpoint", "model_model", "model_key"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = provider === "workbuddy";
  });
  const help = document.getElementById("provider-help");
  if (help) {
    help.textContent = provider === "workbuddy"
      ? "界面不调用模型。调色与建档分析都在 WorkBuddy 会话里用项目自带的 MCP 工具执行；界面负责准备参数、复制指令、查看结果。"
      : "界面直接调用这个 OpenAI 兼容端点；地址、模型名与 Key 都会用到。";
  }
  const banner = document.getElementById("provider-banner");
  if (banner) {
    banner.innerHTML = provider === "workbuddy"
      ? "WorkBuddy Agent 模式：不内置、也不需要 API。调色页按钮会变成「复制调色指令」，建档页会变成「复制分析指令」。"
      : '不内置任何 API。这里填的地址与密钥保存在本机 <span class="mono">colorui/config.json</span>，只在「建档 → 自动分析」或「调色」由你点击时使用。';
  }
}

/* ------------------------------ 事件 ------------------------------ */

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-act]");
  if (!target) return;
  const act = target.dataset.act;

  if (act === "theme") {
    cycleTheme();
  }
  if (act === "dec-refresh") {
    state.decode.readiness = null;
    state.sessions = null;
    await routeDecode();
    toast("已刷新环境");
  }
  if (act === "dec-photo") {
    state.decode.photo = target.dataset.path || "";
    const input = document.getElementById("dec-photo");
    if (input) input.value = state.decode.photo;
    updateDecodeUI();
  }
  if (act === "dec-start") {
    await startDecode();
  }
  if (act === "bf-check") {
    await bfRun(async () => {
      const b = state.build;
      const dir = b.input_dir.trim();
      if (!dir) throw new Error("先填目录");
      const res = await api("/api/build/preflight", { method: "POST", body: { input_dir: dir } });
      b.preflight = res;
      const defs = buildDefaults();
      if (res.kind === "raw" && !b.output_dir) b.output_dir = defs.pre;
      if (!b.build_root) b.build_root = defs.build;
      if (!b.out_dir) b.out_dir = defs.pkg;
      syncBuildInputs();
      toast(`${res.total} 张 · ${res.kind === "preprocessed" ? "可直接启动构建" : "需要先预处理"}`);
    });
  }
  if (act === "bf-preprocess") {
    await bfRun(async () => {
      const b = state.build;
      if (!b.output_dir.trim()) throw new Error("先填预处理输出目录");
      const res = await api("/api/build/preprocess", {
        method: "POST",
        body: { input_dir: b.input_dir, output_dir: b.output_dir },
      });
      b.job = res.job;
      b.final = null;
      b.pkg = null;
      pollBuildJob(res.job.id, "preprocess");
    });
  }
  if (act === "bf-run") {
    await bfRun(async () => {
      const b = state.build;
      if (b.job?.status === "running") throw new Error("当前已有任务在运行，等它结束或取消");
      if (!b.status && (!b.preflight || b.preflight.kind !== "preprocessed")) throw new Error("先检查目录，确认是预处理输出");
      if (!b.build_root.trim()) throw new Error("先填构建目录");
      if (!providerMode() && !modelReady()) throw new Error("先在设置里填 API 地址、模型名与 Key");

      let status = b.status;
      if (!status) {
        const res = await api("/api/build/start", {
          method: "POST",
          body: { input_dir: b.input_dir, build_root: b.build_root, limit: b.limit || 0 },
        });
        b.final = null;
        b.pkg = null;
        await refreshBuildStatus();
        status = b.status;
        toast(`已创建 ${res.task_count} 个任务`);
      }
      if (status?.finalized) {
        if (!status.profile_ready) throw new Error("构建已收口但缺档案，请先点上方「补生成档案」");
        toast("构建已收口，直接打包即可");
        return;
      }

      if (providerMode()) {
        await copyText(buildAgentPrompt(), "已复制分析收口指令，粘贴到 WorkBuddy 会话");
        return;
      }

      const counts = status?.counts || {};
      if ((counts.pending || 0) === 0) {
        if ((counts.submitted || 0) > 0) {
          const res = await api("/api/build/finalize", { method: "POST", body: { build_root: b.build_root } });
          b.final = res;
          await refreshBuildStatus();
          toast(`已收口 · 覆盖率 ${res.summary?.coverage == null ? "—" : pct(res.summary.coverage)}`);
          return;
        }
        throw new Error("没有可分析的任务");
      }

      const res = await api("/api/build/analyze", {
        method: "POST",
        body: { build_root: b.build_root, max_images: b.max_images || 0 },
      });
      b.job = res.job;
      b.autoFinalize = true;
      pollBuildJob(res.job.id, "analyze");
    });
  }
  if (act === "bf-compose") {
    await bfRun(async () => {
      const b = state.build;
      const res = await api("/api/build/compose", { method: "POST", body: { build_root: b.build_root } });
      b.final = null;
      await refreshBuildStatus();
      toast(`已生成档案：${(res.compose?.buckets || []).length} 桶 / ${res.compose?.parameters || 0} 参数`);
    });
  }
  if (act === "bf-package") {
    await bfRun(async () => {
      const b = state.build;
      if (!b.out_dir.trim()) throw new Error("先填包输出目录");
      const res = await api("/api/build/package", {
        method: "POST",
        body: { build_root: b.build_root, out_dir: b.out_dir, overwrite: b.overwrite },
      });
      b.pkg = res;
      toast("包已生成");
    });
  }
  if (act === "bf-cancel") {
    await bfRun(async () => {
      const b = state.build;
      if (!b.job) return;
      await api(`/api/build/jobs/${encodeURIComponent(b.job.id)}/cancel`, { method: "POST" });
      toast("已请求取消");
    });
  }
  if (act === "bf-refresh") {
    await refreshBuildStatus();
    toast("已刷新");
  }

  if (act === "refresh-overview") {
    state.overview = await api("/api/overview");
    routeOverview();
    toast("已刷新");
  }
  if (act === "refresh-sessions") {
    state.sessions = await api("/api/sessions");
    routeSessions();
    toast("已刷新");
  }
  if (act === "save-package-roots") {
    const msg = document.getElementById("pkg-roots-msg");
    const roots = (document.getElementById("pkg-roots")?.value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!roots.length) {
      if (msg) {
        msg.className = "form-msg bad";
        msg.textContent = "至少保留一个目录";
      }
      return;
    }
    try {
      const result = await api("/api/settings", { method: "PUT", body: { package_roots: roots } });
      state.settings = result;
      state.packages = null;
      state.decode.readiness = null;
      await routePackages();
      const next = document.getElementById("pkg-roots-msg");
      if (next) {
        next.className = "form-msg ok";
        next.textContent = "已保存";
      }
      toast("包根目录已保存");
    } catch (error) {
      if (msg) {
        msg.className = "form-msg bad";
        msg.textContent = error.message;
      }
    }
  }
  if (act === "refresh-packages") {
    state.packages = await api("/api/packages");
    routePackages();
    toast("已刷新");
  }
  if (act === "open-session") {
    location.hash = `#/session/${encodeURIComponent(target.dataset.id)}`;
  }
  if (act === "reload-session") {
    const id = state.detail?.id;
    if (id) {
      state.detail = null;
      routeSession(id);
    }
  }
  if (act === "pick") {
    const round = Number(target.dataset.round ?? -1);
    const key = target.dataset.key;
    state.compare.b = key;
    if (round < 0) {
      renderSession();
      return;
    }
    state.pick = round;
    state.roundData = null;
    renderSession();
    if (round) loadRound(state.detail.id, round);
  }
  if (act === "copy") {
    try {
      await navigator.clipboard.writeText(target.dataset.text || "");
      toast("路径已复制");
    } catch {
      toast("复制失败，请手动选择");
    }
  }
  if (act === "save-settings") {
    await saveSettings();
  }
  if (act === "clear-key") {
    state.clearKey = true;
    const input = document.getElementById("model_key");
    if (input) {
      input.value = "";
      input.placeholder = "保存后将清除已存密钥";
    }
    toast("保存后清除密钥");
  }
});

document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.bfield) {
    const key = el.dataset.bfield;
    state.build[key] = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value || 0) : el.value;
    if (key === "input_dir") {
      state.build.preflight = null;
      state.build.status = null;
    }
    if (key === "build_root") state.build.status = null;
  }
  if (el.dataset.dfield) {
    const key = el.dataset.dfield;
    state.decode[key] = el.type === "range" || el.type === "number" ? Number(el.value) : el.value;
    updateDecodeUI();
  }
  if (el.name === "model_provider") updateProviderUI();
  if (el.id === "status-filter") {
    state.filters.status = el.value;
    renderSessionRows();
  }
  if (el.dataset.act === "set-a") {
    state.compare.a = el.value;
    renderSession();
  }
  if (el.dataset.act === "set-b") {
    state.compare.b = el.value;
    renderSession();
  }
});

document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.id === "q") {
    state.filters.q = el.value;
    renderSessionRows();
  }
  if (el.dataset.bfield) {
    const key = el.dataset.bfield;
    state.build[key] = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value || 0) : el.value;
  }
  if (el.dataset.dfield) {
    const key = el.dataset.dfield;
    state.decode[key] = el.type === "range" || el.type === "number" ? Number(el.value) : el.value;
    if (key === "strength" || key === "package" || key === "rounds" || key === "photo") updateDecodeUI();
  }
});

async function saveSettings() {
  const value = (id) => document.getElementById(id)?.value ?? "";
  const payload = {
    sessions_root: value("sessions_root").trim(),
    repo_root: value("repo_root").trim(),
    lr_queue: value("lr_queue").trim(),
    lr_mcp_repo: value("lr_mcp_repo").trim(),
    model: {
      provider: document.querySelector('input[name="model_provider"]:checked')?.value || "api",
      endpoint: value("model_endpoint").trim(),
      model: value("model_model").trim(),
    },
  };
  const key = value("model_key").trim();
  if (key) payload.model.key = key;
  if (state.clearKey) {
    payload.model.key = "";
    state.clearKey = false;
  }
  const msg = document.getElementById("settings-msg");
  if (msg) {
    msg.className = "form-msg";
    msg.textContent = "保存中…";
  }
  try {
    const result = await api("/api/settings", { method: "PUT", body: payload });
    state.settings = result;
    state.health = await api("/api/health");
    state.overview = null;
    state.sessions = null;
    state.packages = null;
    if (msg) {
      msg.className = "form-msg ok";
      msg.textContent = "已保存";
    }
    if ((result.warnings || []).length) toast(result.warnings[0]);
    else toast("设置已保存");
    routeSettings();
    const next = document.getElementById("settings-msg");
    if (next) {
      next.className = "form-msg ok";
      next.textContent = "已保存";
    }
  } catch (error) {
    if (msg) {
      msg.className = "form-msg bad";
      msg.textContent = error.message;
    }
  }
}

/* ------------------------------ 路由 ------------------------------ */

async function route() {
  clearTimeout(sessionLiveTimer);
  const raw = location.hash.replace(/^#/, "") || "/";
  const parts = raw.split("/").filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length || parts[0] === "decode") {
      await routeDecode();
      return;
    }
    if (parts[0] === "overview") {
      await routeOverview();
      return;
    }
    if (parts[0] === "session" && parts[1]) {
      await routeSession(decodeURIComponent(parts[1]), parts[2] ? Number(parts[2]) : null);
      return;
    }
    if (parts[0] === "sessions") {
      await routeSessions();
      return;
    }
    if (parts[0] === "build") {
      await routeBuild();
      return;
    }
    if (parts[0] === "packages") {
      await routePackages();
      return;
    }
    if (parts[0] === "settings") {
      await routeSettings();
      return;
    }
    await routeDecode();
  } catch (error) {
    fatal(error.message);
  }
}

window.addEventListener("hashchange", route);
route();
