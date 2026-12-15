import type { CredentialSpec, UsageSnapshot } from "../status.ts"

/**
 * Static list of provider ids a config may mention.
 *
 * It stays separate from PROVIDERS so a config written for a later phase still
 * parses, while only registered adapters render.
 */
export const PROVIDER_IDS = ["opencode-go", "commandcode"] as const

export type ProviderId = (typeof PROVIDER_IDS)[number]

export type QuotaProvider = {
  id: ProviderId
  /** Sidebar subheader and setup text. */
  label: string
  /** Footer and collapsed-summary prefix. */
  shortLabel: string
  credentials: CredentialSpec
  /** Appended to the "no credential found" diagnostic. */
  setupHint: string
  read: (token: string, signal: AbortSignal) => Promise<UsageSnapshot>
}
