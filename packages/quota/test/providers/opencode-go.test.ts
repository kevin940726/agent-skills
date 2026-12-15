import test from "node:test"
import assert from "node:assert/strict"
import { authErrorDetail, isNotSubscribed, normalizeUsage } from "../../providers/opencode-go.ts"

const valid = {
  usage: {
    rolling: { status: "ok", percent: 12, resetsAt: "2026-11-12T07:35:14.962Z" },
    weekly: { status: "rate-limited", percent: 87, resetsAt: "2026-11-18T07:23:57.154Z" },
    monthly: { status: "ok", percent: 100, resetsAt: "2026-12-11T07:14:46.000Z" },
  },
}

test("normalizes the three Go windows", () => {
  const snapshot = normalizeUsage(valid)
  assert.equal(snapshot.state, "ok")
  assert.deepEqual(
    snapshot.windows.map((window) => [window.key, window.label, window.percentUsed]),
    [
      ["rolling", "Rolling", 12],
      ["weekly", "Weekly", 100],
      ["monthly", "Monthly", 100],
    ],
  )
})

test("reports a missing usage object as a changed contract", () => {
  const snapshot = normalizeUsage({})
  assert.equal(snapshot.state, "error")
  assert.match(snapshot.detail ?? "", /no usage object/)
})

test("reports a malformed window instead of rendering it", () => {
  const snapshot = normalizeUsage({ usage: { ...valid.usage, weekly: { status: "ok", percent: 101 } } })
  assert.equal(snapshot.state, "error")
  assert.match(snapshot.detail ?? "", /weekly percent/)
})

test("reports a non-ISO reset timestamp", () => {
  const snapshot = normalizeUsage({
    usage: { ...valid.usage, rolling: { status: "ok", percent: 1, resetsAt: "soon" } },
  })
  assert.equal(snapshot.state, "error")
  assert.match(snapshot.detail ?? "", /resetsAt/)
})

test("recognizes the entitlement error and its message", () => {
  const body = { type: "error", error: { type: "EntitlementError", message: "no go plan" } }
  assert.equal(isNotSubscribed(403, body), true)
  assert.equal(isNotSubscribed(401, body), false)
  assert.equal(authErrorDetail(body), "no go plan")
})
