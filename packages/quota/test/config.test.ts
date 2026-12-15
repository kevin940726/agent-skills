import test from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_POLL_MS } from "../status.ts"
import { MIN_POLL_MS, defaultConfig, normalizeConfig } from "../config.ts"

test("defaults enable both providers and the footer", () => {
  const config = defaultConfig()
  assert.equal(config.providers["opencode-go"].enabled, true)
  assert.equal(config.providers.commandcode.enabled, true)
  assert.equal(config.pollMs, DEFAULT_POLL_MS)
  assert.equal(config.footer, true)
})

test("reads a per-provider enabled flag", () => {
  const config = normalizeConfig({ providers: { commandcode: { enabled: false } } })
  assert.equal(config.providers["opencode-go"].enabled, true)
  assert.equal(config.providers.commandcode.enabled, false)
})

test("ignores unknown providers, unknown keys, and wrong types", () => {
  const config = normalizeConfig({
    providers: { nope: { enabled: false }, commandcode: { enabled: "no" } },
    footer: "yes",
    extra: 1,
  })
  assert.equal(config.providers.commandcode.enabled, true)
  assert.equal(config.footer, true)
})

test("clamps an unsafe poll interval", () => {
  assert.equal(normalizeConfig({ pollMs: 1 }).pollMs, MIN_POLL_MS)
  assert.equal(normalizeConfig({ pollMs: Number.NaN }).pollMs, DEFAULT_POLL_MS)
})

test("honors footer false and a valid poll interval", () => {
  const config = normalizeConfig({ footer: false, pollMs: 60_000 })
  assert.equal(config.footer, false)
  assert.equal(config.pollMs, 60_000)
})
