/**
 * Command Code (GOAT and other capped plans) quota.
 *
 * These are the CLI's own `/alpha` routes, not a documented public API. Every
 * field is validated and every failure degrades to a readable state, because a
 * shape change here should not render as a zero-quota bar.
 *
 * The five-hour cap is 20% of the monthly pool and the weekly cap is 50%, so the
 * pool is inferred from those caps instead of assuming the plan's headline
 * dollar figure. GOAT advertises "up to $100" while the pool depends on the
 * model mix, and hardcoding $100 would overstate headroom.
 */

import {
  WINDOWS,
  emptySnapshot,
  isRecord,
  redact,
  type UsageSnapshot,
  type Window,
  type WindowKey,
} from "../status.ts"
import type { QuotaProvider } from "./types.ts"

export const BASE_URL = "https://api.commandcode.ai"
export const TOKEN_ENVS = ["CMD_API_KEY", "COMMANDCODE_API_KEY"] as const

/** The first-party CLI's identifier. Cloudflare rejects bot-looking agents. */
const USER_AGENT = "cli"

type HttpResult = {
  status: number
  ok: boolean
  body: unknown
  text: string
  networkError?: boolean
}

const label = (key: WindowKey) => WINDOWS.find((window) => window.key === key)?.label ?? key

function numberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key]
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function isoFromMs(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return ""
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString()
}

function isoFromString(value: unknown): string {
  if (typeof value !== "string") return ""
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString()
}

function orgIdFrom(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.org)) return null
  const id = body.org.id
  return typeof id === "string" && id ? id : null
}

function messageFrom(body: unknown): string | null {
  if (!isRecord(body)) return null
  const direct = body.message
  if (typeof direct === "string" && direct.trim()) return direct.trim()
  const error = body.error
  if (isRecord(error) && typeof error.message === "string" && error.message.trim()) return error.message.trim()
  return null
}

function isCloudflareBlock(result: HttpResult): boolean {
  if (result.status !== 403) return false
  if (isRecord(result.body)) {
    if (result.body.error_code === 1010 || result.body.error_code === "1010") return true
    if (result.body.error_name === "browser_signature_banned") return true
  }
  return result.text.includes("browser_signature_banned") || result.text.includes("Error 1010")
}

async function request(path: string, token: string, signal: AbortSignal): Promise<HttpResult> {
  let response: Response
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      // Refuse redirects so the bearer header can never reach another origin.
      redirect: "error",
      signal,
    })
  } catch {
    if (signal.aborted) throw new Error("aborted")
    return { status: 0, ok: false, body: null, text: "network error", networkError: true }
  }

  const text = await response.text().catch(() => "")
  let body: unknown
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = undefined
  }
  return { status: response.status, ok: response.ok, body, text }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function unauthenticated(result: HttpResult, token: string): UsageSnapshot {
  const reason = messageFrom(result.body)
  return emptySnapshot({
    state: "unauthenticated",
    fetchedAt: Date.now(),
    detail: reason
      ? redact(reason, token)
      : "credential rejected. Run /connect in OpenCode and pick CommandCode",
  })
}

function failure(result: HttpResult, token: string): UsageSnapshot {
  if (result.networkError) {
    return emptySnapshot({ state: "retryable", fetchedAt: Date.now(), detail: "network error" })
  }
  if (isCloudflareBlock(result)) {
    return emptySnapshot({
      state: "error",
      fetchedAt: Date.now(),
      detail: "Cloudflare blocked the request (1010). The alpha route may have changed.",
    })
  }
  if (result.status === 404) {
    return emptySnapshot({
      state: "error",
      fetchedAt: Date.now(),
      detail: "Command Code usage route is unavailable (404). The alpha route may have changed.",
    })
  }
  return emptySnapshot({
    state: isRetryableStatus(result.status) ? "retryable" : "error",
    fetchedAt: Date.now(),
    detail: `HTTP ${result.status}: ${redact(result.text, token)}`,
  })
}

type LimitWindow = {
  used: number
  cap: number
  exceeded: boolean
  resetAt: unknown
}

function readWindow(body: Record<string, unknown>, key: string): LimitWindow | null {
  const limits = body.windowLimits
  if (!isRecord(limits)) return null
  const entry = limits[key]
  if (!isRecord(entry)) return null
  const used = numberField(entry, "used")
  const cap = numberField(entry, "cap")
  if (used === null || cap === null || cap <= 0) return null
  return { used, cap, exceeded: entry.exceeded === true, resetAt: entry.resetAt }
}

/**
 * Builds the three rows from the credits and subscriptions payloads.
 *
 * Returns a string instead of a snapshot so the caller can turn a shape change
 * into an `error` state with one detail line. Subscriptions is allowed to be
 * null: the month still has a percentage, but its countdown reads "unknown"
 * rather than inventing a reset date.
 */
export function buildWindows(credits: unknown, subscriptions: unknown): Window[] | string {
  if (!isRecord(credits)) return "credits response was not an object"
  const five = readWindow(credits, "fiveHour")
  if (!five) return "credits response changed: fiveHour window is missing or malformed"
  const weekly = readWindow(credits, "weekly")
  if (!weekly) return "credits response changed: weekly window is missing or malformed"

  const creditBlock = credits.credits
  if (!isRecord(creditBlock)) return "credits response changed: credits object is missing"
  const monthlyCredits = numberField(creditBlock, "monthlyCredits")
  if (monthlyCredits === null) return "credits response changed: monthlyCredits is missing"

  const pool = five.cap * 5
  const monthlyUsed = pool - monthlyCredits
  const periodEnd = isRecord(subscriptions) && isRecord(subscriptions.data) ? subscriptions.data.currentPeriodEnd : null

  return [
    {
      key: "rolling",
      label: label("rolling"),
      percentUsed: five.exceeded ? 100 : clampPercent((five.used / five.cap) * 100),
      resetsAt: isoFromMs(five.resetAt),
    },
    {
      key: "weekly",
      label: label("weekly"),
      percentUsed: weekly.exceeded ? 100 : clampPercent((weekly.used / weekly.cap) * 100),
      resetsAt: isoFromMs(weekly.resetAt),
    },
    {
      key: "monthly",
      label: label("monthly"),
      percentUsed: clampPercent((monthlyUsed / pool) * 100),
      resetsAt: isoFromString(periodEnd),
    },
  ]
}

export async function fetchUsage(token: string, signal: AbortSignal): Promise<UsageSnapshot> {
  const whoami = await request("/alpha/whoami?limits=1", token, signal)
  if (whoami.status === 401) return unauthenticated(whoami, token)

  const orgId = orgIdFrom(whoami.body)
  const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : ""
  const [credits, subscriptions] = await Promise.all([
    request(`/alpha/billing/credits${query}`, token, signal),
    request(`/alpha/billing/subscriptions${query}`, token, signal),
  ])

  if (credits.status === 401) return unauthenticated(credits, token)
  if (!credits.ok) return failure(credits, token)

  const windows = buildWindows(credits.body, subscriptions.ok ? subscriptions.body : null)
  if (typeof windows === "string") {
    return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: windows })
  }
  return { state: "ok", windows, fetchedAt: Date.now(), detail: null }
}

export const commandCode: QuotaProvider = {
  id: "commandcode",
  label: "Command Code",
  shortLabel: "CC",
  credentials: {
    envNames: TOKEN_ENVS,
    integrationIds: ["commandcode"],
    readAuthFile: false,
  },
  setupHint: "Run /connect in OpenCode and pick CommandCode, or set CMD_API_KEY",
  read: fetchUsage,
}
