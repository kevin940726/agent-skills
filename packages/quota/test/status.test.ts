import test from "node:test"
import assert from "node:assert/strict"
import { bar, tokenFromAuth, tokenFromCredentials, until } from "../status.ts"

test("credential store prefers the first integration id", () => {
  const payload = {
    data: [
      { integrationID: "opencode", active: true, value: { type: "key", key: "legacy" } },
      { integrationID: "opencode-go", active: true, value: { type: "key", key: "primary" } },
    ],
  }
  assert.equal(tokenFromCredentials(payload, ["opencode-go", "opencode"]), "primary")
})

test("credential store skips inactive and non-key entries", () => {
  const payload = [
    { integrationID: "commandcode", active: false, value: { type: "key", key: "inactive" } },
    { integrationID: "commandcode", active: true, value: { type: "oauth", key: "oauth" } },
    { integrationID: "commandcode", active: true, value: { type: "key", key: " usable " } },
  ]
  assert.equal(tokenFromCredentials(payload, ["commandcode"]), "usable")
})

test("credential store accepts the wrapped HTTP shape and misses cleanly", () => {
  assert.equal(tokenFromCredentials({ data: [] }, ["commandcode"]), null)
  assert.equal(tokenFromCredentials(null, ["commandcode"]), null)
  assert.equal(
    tokenFromCredentials({ data: [{ integrationID: "other", value: { type: "key", key: "x" } }] }, ["commandcode"]),
    null,
  )
})

test("auth.json accepts both credential spellings", () => {
  assert.equal(tokenFromAuth({ "opencode-go": { type: "api", key: "old" } }, ["opencode-go"]), "old")
  assert.equal(tokenFromAuth({ commandcode: { type: "key", key: "new" } }, ["commandcode"]), "new")
  assert.equal(tokenFromAuth({ commandcode: { type: "key", key: "   " } }, ["commandcode"]), null)
})

test("until pads every countdown to seven columns", () => {
  assert.equal(until("2000-01-01T00:00:00.000Z"), "    now")
  assert.equal(until("not a date"), "unknown")
  assert.equal(until(new Date(Date.now() + 90 * 60_000).toISOString()).length, 7)
})

test("bar fills proportionally and clamps", () => {
  assert.equal(bar(0, 10), "░░░░░░░░░░")
  assert.equal(bar(50, 10), "█████░░░░░")
  assert.equal(bar(100, 10), "██████████")
  assert.equal(bar(140, 10), "██████████")
})
