import { commandCode } from "./commandcode.ts"
import { opencodeGo } from "./opencode-go.ts"
import type { QuotaProvider } from "./types.ts"

/** Registered adapters. A config id without an entry here renders nothing. */
export const PROVIDERS: readonly QuotaProvider[] = [opencodeGo, commandCode]

export type { ProviderId, QuotaProvider } from "./types.ts"
export { PROVIDER_IDS } from "./types.ts"
