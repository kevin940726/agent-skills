import test from "node:test"
import assert from "node:assert/strict"
import { buildWindows, fetchUsage } from "../../providers/commandcode.ts"

const credits = {
  credits: { monthlyCredits: 67.8497825572, purchasedCredits: 0, freeCredits: 0 },
  windowLimits: {
    limited: true,
    exceeded: null,
    fiveHour: { used: 0.5943228564, cap: 14, exceeded: false, resetAt: 1794468914962 },
    weekly: { used: 2.1502174428, cap: 35, exceeded: false, resetAt: 1794986637154 },
  },
}

const subscriptions = {
  success: true,
  data: { planId: "individual-goat", status: "active", currentPeriodEnd: "2026-12-11T07:14:46.000Z" },
}

test("builds the three GOAT windows from credits and subscriptions", () => {
  const windows = buildWindows(credits, subscriptions)
  assert.ok(Array.isArray(windows))
  assert.deepEqual(
    windows.map((window) => [window.key, window.label, window.percentUsed, window.resetsAt]),
    [
      ["rolling", "Rolling", 4, "2026-11-12T07:35:14.962Z"],
      ["weekly", "Weekly", 6, "2026-11-18T07:23:57.154Z"],
      ["monthly", "Monthly", 3, "2026-12-11T07:14:46.000Z"],
    ],
  )
})

test("a fully consumed window reports 100", () => {
  const windows = buildWindows(
    {
      ...credits,
      windowLimits: {
        ...credits.windowLimits,
        fiveHour: { ...credits.windowLimits.fiveHour, exceeded: true },
        weekly: { ...credits.windowLimits.weekly, exceeded: true },
      },
    },
    subscriptions,
  )
  assert.ok(Array.isArray(windows))
  assert.equal(windows[0].percentUsed, 100)
  assert.equal(windows[1].percentUsed, 100)
})

test("clamps a monthly balance outside the inferred pool", () => {
  const full = buildWindows({ ...credits, credits: { monthlyCredits: 70 } }, null)
  assert.ok(Array.isArray(full))
  assert.equal(full[2].percentUsed, 0)
  const over = buildWindows({ ...credits, credits: { monthlyCredits: 80 } }, null)
  assert.ok(Array.isArray(over))
  assert.equal(over[2].percentUsed, 0)
  const empty = buildWindows({ ...credits, credits: { monthlyCredits: 0 } }, null)
  assert.ok(Array.isArray(empty))
  assert.equal(empty[2].percentUsed, 100)
})

test("a missing subscription leaves the monthly countdown unknown", () => {
  const windows = buildWindows(credits, null)
  assert.ok(Array.isArray(windows))
  assert.equal(windows[2].resetsAt, "")
})

test("reports shape changes instead of guessing", () => {
  const missingFive = buildWindows({ ...credits, windowLimits: { weekly: credits.windowLimits.weekly } }, null)
  assert.equal(typeof missingFive, "string")
  assert.match(missingFive, /fiveHour/)

  const missingMonthly = buildWindows({ ...credits, credits: {} }, null)
  assert.equal(typeof missingMonthly, "string")
  assert.match(missingMonthly, /monthlyCredits/)

  const badCap = buildWindows(
    { ...credits, windowLimits: { ...credits.windowLimits, fiveHour: { ...credits.windowLimits.fiveHour, cap: 0 } } },
    null,
  )
  assert.equal(typeof badCap, "string")
  assert.match(badCap, /fiveHour/)
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

test("fetches with the CLI user agent and adds orgId when an org exists", async (t) => {
  const original = globalThis.fetch
  const calls: Array<{ url: string; auth: string | null; userAgent: string | null }> = []
  t.after(() => {
    globalThis.fetch = original
  })

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({
      url,
      auth: headers.get("authorization"),
      userAgent: headers.get("user-agent"),
    })
    if (url.includes("/alpha/whoami")) return jsonResponse({ success: true, org: { id: "org_1" } })
    if (url.includes("/alpha/billing/credits")) return jsonResponse(credits)
    if (url.includes("/alpha/billing/subscriptions")) return jsonResponse(subscriptions)
    return jsonResponse({}, 404)
  }) as typeof fetch

  const snapshot = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(snapshot.state, "ok")
  assert.equal(snapshot.windows.length, 3)
  assert.ok(calls.every((call) => call.auth === "Bearer fake-token"))
  assert.ok(calls.every((call) => call.userAgent === "cli"))
  assert.ok(calls.some((call) => call.url.includes("/alpha/whoami?limits=1")))
  assert.ok(
    calls
      .filter((call) => call.url.includes("/alpha/billing/"))
      .every((call) => call.url.includes("?orgId=org_1")),
  )
})

test("maps a rejected key, a Cloudflare block, a missing route, and a server fault", async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })

  globalThis.fetch = (async () => jsonResponse({ message: "bad key" }, 401)) as typeof fetch
  const rejected = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(rejected.state, "unauthenticated")
  assert.equal(rejected.detail, "bad key")

  globalThis.fetch = (async () =>
    jsonResponse({ error_code: 1010, error_name: "browser_signature_banned" }, 403)) as typeof fetch
  const blocked = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(blocked.state, "error")
  assert.match(blocked.detail ?? "", /Cloudflare/)

  globalThis.fetch = (async () => jsonResponse({}, 404)) as typeof fetch
  const missing = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(missing.state, "error")
  assert.match(missing.detail ?? "", /unavailable/)

  globalThis.fetch = (async () => jsonResponse({}, 500)) as typeof fetch
  const fault = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(fault.state, "retryable")
})

test("keeps rolling and weekly when subscriptions fails", async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes("/alpha/whoami")) return jsonResponse({ success: true, org: null })
    if (url.includes("/alpha/billing/credits")) return jsonResponse(credits)
    return jsonResponse({}, 500)
  }) as typeof fetch

  const snapshot = await fetchUsage("fake-token", new AbortController().signal)
  assert.equal(snapshot.state, "ok")
  assert.equal(snapshot.windows.length, 3)
  assert.equal(snapshot.windows[2].resetsAt, "")
})
