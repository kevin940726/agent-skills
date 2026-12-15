/**
 * OpenCode Go usage.
 *
 * The endpoint is `https://opencode.ai/zen/go/v1/usage`, part of the same
 * documented surface as the Go inference routes. It reports a percentage per
 * window, so there is no currency math here at all.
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

export const USAGE_URL = "https://opencode.ai/zen/go/v1/usage"
export const TOKEN_ENV = "OPENCODE_API_KEY"

/** `opencode-go` is what `/connect` uses; `opencode` is the legacy alias. */
export const AUTH_KEYS = ["opencode-go", "opencode"] as const

function normalizeWindow(key: WindowKey, label: string, value: unknown): Window | string {
  if (!isRecord(value)) return `${key} window is missing or malformed`
  const { status, percent, resetsAt } = value
  if (status !== "ok" && status !== "rate-limited") return `${key} status is not ok or rate-limited`
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    return `${key} percent must be a number from 0 to 100`
  }
  if (typeof resetsAt !== "string" || Number.isNaN(Date.parse(resetsAt))) {
    return `${key} resetsAt must be an ISO timestamp`
  }
  return {
    key,
    label,
    // A rate-limited window is by definition fully consumed. Carried on the
    // percentage rather than as a separate flag, because that is the only
    // thing the bar renders. The API's own status is not surfaced separately.
    percentUsed: status === "rate-limited" ? 100 : percent,
    resetsAt: new Date(resetsAt).toISOString(),
  }
}

export function normalizeUsage(body: unknown): UsageSnapshot {
  if (!isRecord(body)) return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: "response was not an object" })
  const usage = body.usage
  if (!isRecord(usage)) return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: "response changed: no usage object" })

  const windows: Window[] = []
  for (const { key, label } of WINDOWS) {
    const result = normalizeWindow(key, label, usage[key])
    if (typeof result === "string") {
      return emptySnapshot({ state: "error", fetchedAt: Date.now(), detail: `response changed: ${result}` })
    }
    windows.push(result)
  }
  return { state: "ok", windows, fetchedAt: Date.now(), detail: null }
}

/** 403 with this body means "no Go subscription", not "bad credential". */
export function isNotSubscribed(status: number, body: unknown): boolean {
  if (status !== 403 || !isRecord(body)) return false
  const error = body.error
  return body.type === "error" && isRecord(error) && error.type === "EntitlementError"
}

/**
 * The server's own explanation for a rejected credential, when it sends one.
 *
 * Worth surfacing rather than swallowing: `api_key_expired` is the common case,
 * and the generic sentence points at `/connect`, which cannot renew a key the
 * console issued. Redacted and truncated by the caller before it is displayed.
 */
export function authErrorDetail(body: unknown): string | null {
  if (!isRecord(body)) return null
  const error = body.error
  if (!isRecord(error)) return null
  const message = error.message
  return typeof message === "string" && message.trim() ? message.trim() : null
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

export async function fetchUsage(token: string, signal: AbortSignal): Promise<UsageSnapshot> {
  let response: Response
  try {
    response = await fetch(USAGE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      // Refuse redirects so the bearer header can never reach another origin.
      redirect: "error",
      signal,
    })
  } catch {
    if (signal.aborted) throw new Error("aborted")
    return emptySnapshot({ state: "retryable", fetchedAt: Date.now(), detail: "network error" })
  }

  const text = await response.text().catch(() => "")
  let body: unknown
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = undefined
  }

  if (response.status === 401) {
    const reason = authErrorDetail(body)
    return emptySnapshot({
      state: "unauthenticated",
      fetchedAt: Date.now(),
      detail: reason
        ? redact(reason, token)
        : "credential rejected. Run /connect in OpenCode and pick OpenCode Go",
    })
  }
  if (isNotSubscribed(response.status, body)) {
    return emptySnapshot({ state: "notSubscribed", fetchedAt: Date.now(), detail: "no Go subscription on this workspace" })
  }
  if (!response.ok) {
    const state: UsageSnapshot["state"] = isRetryableStatus(response.status) ? "retryable" : "error"
    return emptySnapshot({ state, fetchedAt: Date.now(), detail: `HTTP ${response.status}: ${redact(text, token)}` })
  }

  return normalizeUsage(body)
}

export const opencodeGo: QuotaProvider = {
  id: "opencode-go",
  label: "OpenCode Go",
  shortLabel: "Go",
  credentials: {
    envNames: [TOKEN_ENV],
    integrationIds: AUTH_KEYS,
    readAuthFile: true,
  },
  setupHint: `Run /connect in OpenCode and pick OpenCode Go, or set ${TOKEN_ENV}`,
  read: fetchUsage,
}
