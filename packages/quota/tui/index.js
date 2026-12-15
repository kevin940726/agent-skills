// tui.tsx
import { createTextNode as _$createTextNode } from "@opentui/solid";
import { createComponent as _$createComponent } from "@opentui/solid";
import { memo as _$memo } from "@opentui/solid";
import { effect as _$effect } from "@opentui/solid";
import { insertNode as _$insertNode } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
import { For, Show, onCleanup } from "solid-js";

// status.ts
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
var DEFAULT_POLL_MS = 5 * 6e4;
var REQUEST_TIMEOUT_MS = 1e4;
var WINDOWS = [
  { key: "rolling", label: "Rolling" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" }
];
function emptySnapshot(overrides = {}) {
  return { state: "unconfigured", windows: [], fetchedAt: null, detail: null, ...overrides };
}
function authPaths() {
  const home = homedir();
  const dirs = [
    process.env.XDG_DATA_HOME ? join(process.env.XDG_DATA_HOME, "opencode") : null,
    join(home, ".local", "share", "opencode"),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "opencode") : null,
    process.env.APPDATA ? join(process.env.APPDATA, "opencode") : null,
    join(home, "Library", "Application Support", "opencode"),
    join(home, ".opencode")
  ];
  return [...new Set(dirs.filter((d) => Boolean(d)))].map((dir) => join(dir, "auth.json"));
}
function tokenFromAuth(auth, integrationIds) {
  if (!isRecord(auth)) return null;
  for (const id of integrationIds) {
    const entry = auth[id];
    if (!isRecord(entry)) continue;
    const { type, key: value } = entry;
    const usable = type === void 0 || type === "api" || type === "key";
    if (usable && typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}
function tokenFromCredentials(payload, integrationIds) {
  const entries = isRecord(payload) && Array.isArray(payload.data) ? payload.data : payload;
  if (!Array.isArray(entries)) return null;
  for (const id of integrationIds) {
    for (const entry of entries) {
      if (!isRecord(entry) || entry.integrationID !== id) continue;
      if (entry.active === false) continue;
      const value = entry.value;
      if (!isRecord(value) || value.type !== "key") continue;
      const secret = typeof value.key === "string" ? value.key.trim() : "";
      if (secret) return secret;
    }
  }
  return null;
}
async function readAuthToken(integrationIds) {
  for (const path of authPaths()) {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      const token = tokenFromAuth(parsed, integrationIds);
      if (token) return token;
    } catch {
    }
  }
  return null;
}
function resolveTokenFromEnv(envNames) {
  for (const name of envNames) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
}
async function resolveToken(spec, loadCredentials) {
  const fromEnv = resolveTokenFromEnv(spec.envNames);
  if (fromEnv) return fromEnv;
  let storeFailure;
  if (loadCredentials) {
    try {
      const fromStore = tokenFromCredentials(await loadCredentials(), spec.integrationIds);
      if (fromStore) return fromStore;
    } catch (error) {
      storeFailure = error;
    }
  }
  if (spec.readAuthFile) {
    const fromFile = await readAuthToken(spec.integrationIds);
    if (fromFile) return fromFile;
  }
  if (storeFailure !== void 0) throw storeFailure;
  return null;
}
function redact(text, token) {
  if (!token) return text;
  return text.replaceAll(token, "[redacted]").slice(0, 200);
}
function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
var pad2 = (value) => String(value).padStart(2, " ");
var COUNTDOWN_WIDTH = 7;
var fit = (text) => text.padStart(COUNTDOWN_WIDTH);
var DAYS_MAX = 99;
function until(iso) {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return fit("unknown");
  const ms = target - Date.now();
  if (ms <= 0) return fit("now");
  const minutes = Math.round(ms / 6e4);
  if (minutes < 60) return fit(`${pad2(minutes)}m`);
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return fit(`${pad2(hours)}h ${pad2(minutes % 60)}m`);
  return fit(`${pad2(Math.min(DAYS_MAX, Math.floor(hours / 24)))}d ${pad2(hours % 24)}h`);
}
function bar(percentUsed, width) {
  const filled = Math.max(0, Math.min(width, Math.round(percentUsed / 100 * width)));
  return "\u2588".repeat(filled) + "\u2591".repeat(width - filled);
}

// providers/types.ts
var PROVIDER_IDS = ["opencode-go", "commandcode"];

// config.ts
var MIN_POLL_MS = 3e4;
function defaultConfig() {
  const providers = {};
  for (const id of PROVIDER_IDS) providers[id] = { enabled: true };
  return { providers, pollMs: DEFAULT_POLL_MS, footer: true };
}
function normalizeConfig(options) {
  const config = defaultConfig();
  if (!isRecord(options)) return config;
  if (isRecord(options.providers)) {
    for (const id of PROVIDER_IDS) {
      const entry = options.providers[id];
      if (isRecord(entry) && typeof entry.enabled === "boolean") {
        config.providers[id].enabled = entry.enabled;
      }
    }
  }
  if (typeof options.pollMs === "number" && Number.isFinite(options.pollMs)) {
    config.pollMs = Math.max(MIN_POLL_MS, Math.round(options.pollMs));
  }
  if (typeof options.footer === "boolean") {
    config.footer = options.footer;
  }
  return config;
}

// providers/commandcode.ts
var BASE_URL = "https://api.commandcode.ai";
var TOKEN_ENVS = ["CMD_API_KEY", "COMMANDCODE_API_KEY"];
var USER_AGENT = "cli";
var label = (key) => WINDOWS.find((window) => window.key === key)?.label ?? key;
function numberField(record, key) {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function clampPercent(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}
function isoFromMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
function isoFromString(value) {
  if (typeof value !== "string") return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
function orgIdFrom(body) {
  if (!isRecord(body) || !isRecord(body.org)) return null;
  const id = body.org.id;
  return typeof id === "string" && id ? id : null;
}
function messageFrom(body) {
  if (!isRecord(body)) return null;
  const direct = body.message;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const error = body.error;
  if (isRecord(error) && typeof error.message === "string" && error.message.trim()) return error.message.trim();
  return null;
}
function isCloudflareBlock(result) {
  if (result.status !== 403) return false;
  if (isRecord(result.body)) {
    if (result.body.error_code === 1010 || result.body.error_code === "1010") return true;
    if (result.body.error_name === "browser_signature_banned") return true;
  }
  return result.text.includes("browser_signature_banned") || result.text.includes("Error 1010");
}
async function request(path, token, signal) {
  let response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": USER_AGENT
      },
      // Refuse redirects so the bearer header can never reach another origin.
      redirect: "error",
      signal
    });
  } catch {
    if (signal.aborted) throw new Error("aborted");
    return { status: 0, ok: false, body: null, text: "network error", networkError: true };
  }
  const text = await response.text().catch(() => "");
  let body;
  try {
    body = text ? JSON.parse(text) : void 0;
  } catch {
    body = void 0;
  }
  return { status: response.status, ok: response.ok, body, text };
}
function isRetryableStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}
function unauthenticated(result, token) {
  const reason = messageFrom(result.body);
  return emptySnapshot({
    state: "unauthenticated",
    fetchedAt: Date.now(),
    detail: reason ? redact(reason, token) : "credential rejected. Run /connect in OpenCode and pick CommandCode"
  });
}
function failure(result, token) {
  if (result.networkError) {
    return emptySnapshot({ state: "retryable", fetchedAt: Date.now(), detail: "network error" });
  }
  if (isCloudflareBlock(result)) {
    return emptySnapshot({
      state: "error",
      fetchedAt: Date.now(),
      detail: "Cloudflare blocked the request (1010). The alpha route may have changed."
    });
  }
  if (result.status === 404) {
    return emptySnapshot({
      state: "error",
      fetchedAt: Date.now(),
      detail: "Command Code usage route is unavailable (404). The alpha route may have changed."
    });
  }
  return emptySnapshot({
    state: isRetryableStatus(result.status) ? "retryable" : "error",
    fetchedAt: Date.now(),
    detail: `HTTP ${result.status}: ${redact(result.text, token)}`
  });
}
function readWindow(body, key) {
  const limits = body.windowLimits;
  if (!isRecord(limits)) return null;
  const entry = limits[key];
  if (!isRecord(entry)) return null;
  const used = numberField(entry, "used");
  const cap = numberField(entry, "cap");
  if (used === null || cap === null || cap <= 0) return null;
  return { used, cap, exceeded: entry.exceeded === true, resetAt: entry.resetAt };
}
function buildWindows(credits, subscriptions) {
  if (!isRecord(credits)) return "credits response was not an object";
  const five = readWindow(credits, "fiveHour");
  if (!five) return "credits response changed: fiveHour window is missing or malformed";
  const weekly = readWindow(credits, "weekly");
  if (!weekly) return "credits response changed: weekly window is missing or malformed";
  const creditBlock = credits.credits;
  if (!isRecord(creditBlock)) return "credits response changed: credits object is missing";
  const monthlyCredits = numberField(creditBlock, "monthlyCredits");
  if (monthlyCredits === null) return "credits response changed: monthlyCredits is missing";
  const pool = five.cap * 5;
  const monthlyUsed = pool - monthlyCredits;
  const periodEnd = isRecord(subscriptions) && isRecord(subscriptions.data) ? subscriptions.data.currentPeriodEnd : null;
  return [
    {
      key: "rolling",
      label: label("rolling"),
      percentUsed: five.exceeded ? 100 : clampPercent(five.used / five.cap * 100),
      resetsAt: isoFromMs(five.resetAt)
    },
    {
      key: "weekly",
      label: label("weekly"),
      percentUsed: weekly.exceeded ? 100 : clampPercent(weekly.used / weekly.cap * 100),
      resetsAt: isoFromMs(weekly.resetAt)
    },
    {
      key: "monthly",
      label: label("monthly"),
      percentUsed: clampPercent(monthlyUsed / pool * 100),
      resetsAt: isoFromString(periodEnd)
    }
  ];
}
async function fetchUsage(token, signal) {
  const whoami = await request("/alpha/whoami?limits=1", token, signal);
  if (whoami.status === 401) return unauthenticated(whoami, token);
  const orgId = orgIdFrom(whoami.body);
  const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";
  const [credits, subscriptions] = await Promise.all([
    request(`/alpha/billing/credits${query}`, token, signal),
    request(`/alpha/billing/subscriptions${query}`, token, signal)
  ]);
  if (credits.status === 401) return unauthenticated(credits, token);
  if (!credits.ok) return failure(credits, token);
  const windows = buildWindows(credits.body, subscriptions.ok ? subscriptions.body : null);
  if (typeof windows === "string") {
    return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: windows });
  }
  return { state: "ok", windows, fetchedAt: Date.now(), detail: null };
}
var commandCode = {
  id: "commandcode",
  label: "Command Code",
  shortLabel: "CC",
  credentials: {
    envNames: TOKEN_ENVS,
    integrationIds: ["commandcode"],
    readAuthFile: false
  },
  setupHint: "Run /connect in OpenCode and pick CommandCode, or set CMD_API_KEY",
  read: fetchUsage
};

// providers/opencode-go.ts
var USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
var TOKEN_ENV = "OPENCODE_API_KEY";
var AUTH_KEYS = ["opencode-go", "opencode"];
function normalizeWindow(key, label2, value) {
  if (!isRecord(value)) return `${key} window is missing or malformed`;
  const { status, percent, resetsAt } = value;
  if (status !== "ok" && status !== "rate-limited") return `${key} status is not ok or rate-limited`;
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    return `${key} percent must be a number from 0 to 100`;
  }
  if (typeof resetsAt !== "string" || Number.isNaN(Date.parse(resetsAt))) {
    return `${key} resetsAt must be an ISO timestamp`;
  }
  return {
    key,
    label: label2,
    // A rate-limited window is by definition fully consumed. Carried on the
    // percentage rather than as a separate flag, because that is the only
    // thing the bar renders. The API's own status is not surfaced separately.
    percentUsed: status === "rate-limited" ? 100 : percent,
    resetsAt: new Date(resetsAt).toISOString()
  };
}
function normalizeUsage(body) {
  if (!isRecord(body)) return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: "response was not an object" });
  const usage = body.usage;
  if (!isRecord(usage)) return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: "response changed: no usage object" });
  const windows = [];
  for (const { key, label: label2 } of WINDOWS) {
    const result = normalizeWindow(key, label2, usage[key]);
    if (typeof result === "string") {
      return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: `response changed: ${result}` });
    }
    windows.push(result);
  }
  return { state: "ok", windows, fetchedAt: Date.now(), detail: null };
}
function isNotSubscribed(status, body) {
  if (status !== 403 || !isRecord(body)) return false;
  const error = body.error;
  return body.type === "error" && isRecord(error) && error.type === "EntitlementError";
}
function authErrorDetail(body) {
  if (!isRecord(body)) return null;
  const error = body.error;
  if (!isRecord(error)) return null;
  const message = error.message;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}
function isRetryableStatus2(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}
async function fetchUsage2(token, signal) {
  let response;
  try {
    response = await fetch(USAGE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      // Refuse redirects so the bearer header can never reach another origin.
      redirect: "error",
      signal
    });
  } catch {
    if (signal.aborted) throw new Error("aborted");
    return emptySnapshot({ state: "retryable", fetchedAt: Date.now(), detail: "network error" });
  }
  const text = await response.text().catch(() => "");
  let body;
  try {
    body = text ? JSON.parse(text) : void 0;
  } catch {
    body = void 0;
  }
  if (response.status === 401) {
    const reason = authErrorDetail(body);
    return emptySnapshot({
      state: "unauthenticated",
      fetchedAt: Date.now(),
      detail: reason ? redact(reason, token) : "credential rejected. Run /connect in OpenCode and pick OpenCode Go"
    });
  }
  if (isNotSubscribed(response.status, body)) {
    return emptySnapshot({ state: "notSubscribed", fetchedAt: Date.now(), detail: "no Go subscription on this workspace" });
  }
  if (!response.ok) {
    const state = isRetryableStatus2(response.status) ? "retryable" : "error";
    return emptySnapshot({ state, fetchedAt: Date.now(), detail: `HTTP ${response.status}: ${redact(text, token)}` });
  }
  return normalizeUsage(body);
}
var opencodeGo = {
  id: "opencode-go",
  label: "OpenCode Go",
  shortLabel: "Go",
  credentials: {
    envNames: [TOKEN_ENV],
    integrationIds: AUTH_KEYS,
    readAuthFile: true
  },
  setupHint: `Run /connect in OpenCode and pick OpenCode Go, or set ${TOKEN_ENV}`,
  read: fetchUsage2
};

// providers/index.ts
var PROVIDERS = [opencodeGo, commandCode];

// tui.tsx
var LABEL_WIDTH = Math.max(...WINDOWS.map((window) => window.label.length));
var BAR_WIDTH = 10;
var PERCENT_WIDTH = 3;
function CommandRoot(props) {
  const dispose = props.context.keymap.layer(() => ({
    mode: "global",
    priority: 10,
    commands: [{
      id: "quota.toggle",
      title: "Collapse or expand Quota in the sidebar",
      group: "Quota",
      bind: "ctrl+g",
      palette: true,
      enabled: () => true,
      suggested: true,
      run: props.run
    }],
    bindings: ["quota.toggle"]
  }));
  onCleanup(() => {
    if (typeof dispose === "function") dispose();
  });
  return null;
}
var tui_default = {
  id: "quota",
  setup(context) {
    console.log(`[quota] setup; location=${context.location?.directory ?? "-"}`);
    const config = normalizeConfig(context.options);
    const enabledProviders = PROVIDERS.filter((provider) => config.providers[provider.id].enabled);
    const initialSnapshots = {};
    for (const provider of PROVIDERS) {
      initialSnapshots[provider.id] = emptySnapshot({
        state: "loading",
        detail: `connecting to ${provider.label}`
      });
    }
    const [store, setStore] = context.storage.memory("quota", {
      initial: {
        snapshots: initialSnapshots,
        expanded: true
      }
    });
    setStore((draft) => {
      if (!draft.snapshots) draft.snapshots = {};
      for (const provider of PROVIDERS) {
        if (!draft.snapshots[provider.id]) {
          draft.snapshots[provider.id] = emptySnapshot({
            state: "loading",
            detail: `connecting to ${provider.label}`
          });
        }
      }
    });
    let timer;
    let cycle;
    const paused = /* @__PURE__ */ new Set();
    const apply = (provider, next) => {
      console.log(`[quota] ${provider.id} state=${next.state} windows=${next.windows.length} detail=${next.detail ?? "-"}`);
      setStore((draft) => {
        if (!draft.snapshots) draft.snapshots = {};
        const current = draft.snapshots[provider.id];
        if (!current) {
          draft.snapshots[provider.id] = {
            state: next.state,
            windows: next.windows,
            fetchedAt: next.fetchedAt,
            detail: next.detail
          };
          return;
        }
        current.state = next.state;
        current.windows = next.windows;
        current.fetchedAt = next.fetchedAt;
        current.detail = next.detail;
      });
    };
    const stopPolling = () => {
      if (timer) clearInterval(timer);
      timer = void 0;
    };
    const startPolling = () => {
      if (timer) return;
      timer = setInterval(() => void refresh(), config.pollMs);
    };
    async function refreshProvider(provider, signal) {
      try {
        let token;
        try {
          token = await resolveToken(provider.credentials, () => context.client.credential.list({}));
        } catch {
          apply(provider, emptySnapshot({
            state: "retryable",
            fetchedAt: Date.now(),
            detail: "could not read the credential from OpenCode"
          }));
          paused.delete(provider.id);
          return;
        }
        if (!token) {
          apply(provider, emptySnapshot({
            state: "unconfigured",
            detail: `no credential found. ${provider.setupHint}`
          }));
          paused.add(provider.id);
          return;
        }
        const next = await provider.read(token, signal);
        apply(provider, next);
        if (next.state === "unauthenticated" || next.state === "notSubscribed" || next.state === "unconfigured") {
          paused.add(provider.id);
          return;
        }
        paused.delete(provider.id);
      } catch {
        if (!signal.aborted) {
          apply(provider, emptySnapshot({
            state: "retryable",
            fetchedAt: Date.now(),
            detail: "refresh failed"
          }));
        }
        paused.delete(provider.id);
      }
    }
    async function refresh(force = false) {
      cycle?.abort();
      const controller = new AbortController();
      cycle = controller;
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const active = enabledProviders.filter((provider) => force || !paused.has(provider.id));
        await Promise.all(active.map((provider) => refreshProvider(provider, controller.signal)));
        if (enabledProviders.some((provider) => !paused.has(provider.id))) startPolling();
        else stopPolling();
      } finally {
        clearTimeout(timeout);
        if (cycle === controller) cycle = void 0;
      }
    }
    const toggleExpanded = () => {
      const next = !store.expanded;
      setStore((draft) => {
        draft.expanded = next;
      });
      if (next) void refresh(true);
    };
    const snapshotOf = (provider) => store.snapshots[provider.id] ?? emptySnapshot({
      state: "loading",
      detail: `connecting to ${provider.label}`
    });
    const hottest = (snapshot) => {
      let peak = snapshot.windows[0];
      for (const window of snapshot.windows) {
        if (!peak || window.percentUsed > peak.percentUsed) peak = window;
      }
      return peak;
    };
    const visibleProviders = () => enabledProviders.filter((provider) => snapshotOf(provider).state !== "unconfigured");
    const collapsedSummary = () => {
      if (enabledProviders.length === 0) return " (disabled)";
      const states = enabledProviders.map((provider) => snapshotOf(provider).state);
      const ok = enabledProviders.filter((provider) => snapshotOf(provider).state === "ok");
      if (ok.length === 0) {
        if (states.includes("loading")) return " (checking...)";
        if (states.length > 0 && states.every((state) => state === "unconfigured")) return " (setup needed)";
        if (states.includes("unauthenticated")) return " (auth failed)";
        if (states.includes("notSubscribed")) return " (no subscription)";
        return " (error)";
      }
      let peak;
      let peakProvider;
      for (const provider of ok) {
        const candidate = hottest(snapshotOf(provider));
        if (candidate && (!peak || candidate.percentUsed > peak.percentUsed)) {
          peak = candidate;
          peakProvider = provider;
        }
      }
      if (!peak) return null;
      const prefix = enabledProviders.length > 1 && peakProvider ? `${peakProvider.shortLabel} ` : "";
      return ` (${prefix}${peak.label} ${peak.percentUsed}%)`;
    };
    const footerSummary = () => {
      const parts = [];
      for (const provider of enabledProviders) {
        const snapshot = snapshotOf(provider);
        if (snapshot.state !== "ok") continue;
        const peak = hottest(snapshot);
        if (peak) parts.push(`${provider.shortLabel} ${peak.percentUsed}%`);
      }
      return parts.length > 0 ? parts.join(" \xB7 ") : null;
    };
    const windowRow = (window) => (() => {
      var _el$ = _$createElement("box"), _el$2 = _$createElement("text"), _el$3 = _$createElement("text"), _el$4 = _$createElement("text");
      _$insertNode(_el$, _el$2);
      _$insertNode(_el$, _el$3);
      _$insertNode(_el$, _el$4);
      _$setProp(_el$, "flexDirection", "row");
      _$setProp(_el$, "width", "100%");
      _$setProp(_el$, "justifyContent", "space-between");
      _$setProp(_el$, "alignItems", "center");
      _$insert(_el$2, () => window.label.padEnd(LABEL_WIDTH));
      _$insert(_el$3, () => `${bar(window.percentUsed, BAR_WIDTH)} ${String(window.percentUsed).padStart(PERCENT_WIDTH)}%`);
      _$insert(_el$4, () => until(window.resetsAt));
      _$effect((_p$) => {
        var _v$ = context.theme.text.base, _v$2 = context.theme.text.base, _v$3 = context.theme.text.muted;
        _v$ !== _p$.e && (_p$.e = _$setProp(_el$2, "fg", _v$, _p$.e));
        _v$2 !== _p$.t && (_p$.t = _$setProp(_el$3, "fg", _v$2, _p$.t));
        _v$3 !== _p$.a && (_p$.a = _$setProp(_el$4, "fg", _v$3, _p$.a));
        return _p$;
      }, {
        e: void 0,
        t: void 0,
        a: void 0
      });
      return _el$;
    })();
    const providerBlock = (provider) => {
      const snapshot = snapshotOf(provider);
      return (() => {
        var _el$5 = _$createElement("box");
        _$setProp(_el$5, "flexDirection", "column");
        _$insert(_el$5, (() => {
          var _c$ = _$memo(() => enabledProviders.length > 1);
          return () => _c$() && (() => {
            var _el$6 = _$createElement("text");
            _$insert(_el$6, () => provider.label);
            _$effect((_$p) => _$setProp(_el$6, "fg", context.theme.text.muted, _$p));
            return _el$6;
          })();
        })(), null);
        _$insert(_el$5, _$createComponent(Show, {
          get when() {
            return snapshot.state === "ok";
          },
          get fallback() {
            return (() => {
              var _el$7 = _$createElement("text");
              _$insert(_el$7, () => snapshot.detail ?? snapshot.state);
              _$effect((_$p) => _$setProp(_el$7, "fg", context.theme.text.muted, _$p));
              return _el$7;
            })();
          },
          get children() {
            return _$createComponent(For, {
              get each() {
                return snapshot.windows;
              },
              children: (window) => windowRow(window)
            });
          }
        }), null);
        return _el$5;
      })();
    };
    const providerBody = () => {
      const visible = visibleProviders();
      if (enabledProviders.length === 0) {
        return (() => {
          var _el$8 = _$createElement("text");
          _$insertNode(_el$8, _$createTextNode(`No quota providers enabled.`));
          _$effect((_$p) => _$setProp(_el$8, "fg", context.theme.text.muted, _$p));
          return _el$8;
        })();
      }
      if (visible.length === 0) {
        return (() => {
          var _el$0 = _$createElement("text");
          _$insertNode(_el$0, _$createTextNode(`Quota: no credentials found. Run /connect.`));
          _$effect((_$p) => _$setProp(_el$0, "fg", context.theme.text.muted, _$p));
          return _el$0;
        })();
      }
      return (() => {
        var _el$10 = _$createElement("box");
        _$setProp(_el$10, "flexDirection", "column");
        _$insert(_el$10, _$createComponent(For, {
          each: visible,
          children: (provider) => providerBlock(provider)
        }));
        return _el$10;
      })();
    };
    const headerRow = () => {
      const suffix = store.expanded ? "" : collapsedSummary() ?? "";
      return (() => {
        var _el$11 = _$createElement("box"), _el$12 = _$createElement("text"), _el$13 = _$createElement("text"), _el$14 = _$createElement("b"), _el$16 = _$createElement("span");
        _$insertNode(_el$11, _el$12);
        _$insertNode(_el$11, _el$13);
        _$setProp(_el$11, "flexDirection", "row");
        _$setProp(_el$11, "gap", 1);
        _$setProp(_el$11, "onMouseDown", toggleExpanded);
        _$insert(_el$12, () => store.expanded ? "\u25BC" : "\u25B6");
        _$insertNode(_el$13, _el$14);
        _$insertNode(_el$13, _el$16);
        _$insertNode(_el$14, _$createTextNode(`Quota`));
        _$insert(_el$16, suffix);
        _$effect((_p$) => {
          var _v$4 = context.theme.text.base, _v$5 = context.theme.text.base, _v$6 = {
            fg: context.theme.text.muted
          };
          _v$4 !== _p$.e && (_p$.e = _$setProp(_el$12, "fg", _v$4, _p$.e));
          _v$5 !== _p$.t && (_p$.t = _$setProp(_el$13, "fg", _v$5, _p$.t));
          _v$6 !== _p$.a && (_p$.a = _$setProp(_el$16, "style", _v$6, _p$.a));
          return _p$;
        }, {
          e: void 0,
          t: void 0,
          a: void 0
        });
        return _el$11;
      })();
    };
    const disposables = [context.ui.slot({
      append: "sidebar.content",
      // The <box> and the header are unconditional; only the body below is
      // guarded, and by a plain `{cond && ...}` rather than a <Show>. A <Show>
      // whose `when` is false resolves to nothing, and the reconciler then
      // throws `Orphan text error: "" must have a <text> as a parent:
      // __root__`. Wrapping it in a <box> does not help; the throw just moves
      // to the box. The inner <Show> is safe because it always resolves to one
      // branch or the other.
      //
      // The header survives the collapse deliberately. It carries the arrow,
      // and the arrow is the only way back, so a header that collapsed along
      // with its body would leave no click target and force the user onto the
      // keyboard. A collapsed block is not an empty one: the header line is
      // always there, and on failure the diagnostic line is still reachable
      // by expanding.
      render: () => (() => {
        var _el$17 = _$createElement("box");
        _$setProp(_el$17, "flexDirection", "column");
        _$insert(_el$17, headerRow, null);
        _$insert(_el$17, (() => {
          var _c$2 = _$memo(() => !!store.expanded);
          return () => _c$2() && providerBody();
        })(), null);
        return _el$17;
      })()
    }), ...config.footer ? [context.ui.slot({
      append: "home.footer.status",
      // Same expression form and the same reason: this slot's root is
      // itself the conditional, so there is no enclosing <box> to absorb
      // the throw. `summary` is read once, since the guard and the child
      // would otherwise each call footerSummary().
      render: () => {
        const summary = footerSummary();
        return (() => {
          var _el$18 = _$createElement("box");
          _$insert(_el$18, summary && (() => {
            var _el$19 = _$createElement("text");
            _$insert(_el$19, summary);
            _$effect((_$p) => _$setProp(_el$19, "fg", context.theme.text.muted, _$p));
            return _el$19;
          })());
          return _el$18;
        })();
      }
    })] : [], context.ui.slot({
      append: "app",
      render: () => _$createComponent(CommandRoot, {
        context,
        run: toggleExpanded
      })
    })];
    void refresh(true);
    return () => {
      stopPolling();
      cycle?.abort();
      for (const dispose of disposables) {
        if (typeof dispose === "function") dispose();
      }
    };
  }
};
export {
  tui_default as default
};
