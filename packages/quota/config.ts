import { DEFAULT_POLL_MS, isRecord } from "./status.ts"
import { PROVIDER_IDS, type ProviderId } from "./providers/types.ts"

/** Below this, a misconfigured value would hammer the provider. */
export const MIN_POLL_MS = 30_000

export type ProviderConfig = {
  enabled: boolean
}

export type QuotaConfig = {
  providers: Record<ProviderId, ProviderConfig>
  pollMs: number
  footer: boolean
}

export function defaultConfig(): QuotaConfig {
  const providers = {} as Record<ProviderId, ProviderConfig>
  for (const id of PROVIDER_IDS) providers[id] = { enabled: true }
  return { providers, pollMs: DEFAULT_POLL_MS, footer: true }
}

/**
 * Reads the plugin options object from `opencode.json(c)`.
 *
 * Unknown keys are ignored rather than rejected: a config written for a newer
 * plugin version should still load on an older one. Provider entries default to
 * enabled, so a connected provider appears without any config at all.
 */
export function normalizeConfig(options: unknown): QuotaConfig {
  const config = defaultConfig()
  if (!isRecord(options)) return config

  if (isRecord(options.providers)) {
    for (const id of PROVIDER_IDS) {
      const entry = options.providers[id]
      if (isRecord(entry) && typeof entry.enabled === "boolean") {
        config.providers[id].enabled = entry.enabled
      }
    }
  }

  if (typeof options.pollMs === "number" && Number.isFinite(options.pollMs)) {
    config.pollMs = Math.max(MIN_POLL_MS, Math.round(options.pollMs))
  }

  if (typeof options.footer === "boolean") {
    config.footer = options.footer
  }

  return config
}
