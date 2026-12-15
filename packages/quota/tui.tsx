/** @jsxImportSource @opentui/solid */
import { For, Show, onCleanup } from "solid-js"
import {
  REQUEST_TIMEOUT_MS,
  WINDOWS,
  bar,
  emptySnapshot,
  resolveToken,
  until,
  type UsageSnapshot,
  type Window,
} from "./status.ts"
import { normalizeConfig } from "./config.ts"
import { PROVIDERS, type QuotaProvider } from "./providers/index.ts"


/**
 * Widest label in WINDOWS. Padding every label to it keeps the bar and
 * percentage columns flush, so the three rows read as a table instead of
 * drifting right as the label lengths change. Derived rather than hardcoded so
 * a label edit in status.ts cannot silently break the alignment.
 */
const LABEL_WIDTH = Math.max(...WINDOWS.map((window) => window.label.length))

/**
 * Bar cells. 10 puts a full row at 29 columns: LABEL_WIDTH (7) + 10 + the
 * space and percentage group (5) + COUNTDOWN_WIDTH (7). Every cell is 10%, so
 * the exact percentage beside it is what you actually read; the bar is there to
 * make the rows scannable as a column, not to be measured off.
 */
const BAR_WIDTH = 10

/**
 * Width of the percentage column, excluding the % sign.
 *
 * Must be 3, the width of the largest value, and not for tidiness. The bar and
 * percentage are one centred child between two space-between edges. If that
 * middle child changes width, the row's free space changes with it, so the
 * space-between gap changes and Yoga rounds it differently per row, knocking
 * the countdown out by a column. Measured: 3 gives percent and countdown
 * aligned at the same offset on 0%, 87% and 100% rows; 2 does not.
 */
const PERCENT_WIDTH = 3

/**
 * What the plugin holds, which is not the same as what a provider reports.
 *
 * Expansion is a display choice, so it lives here rather than on
 * UsageSnapshot. Putting it there made every adapter and emptySnapshot invent a
 * value none of them has an opinion about, at call sites that only wanted a
 * state and a detail string.
 *
 * It is `expanded` and not `visible` because the header row is on screen either
 * way. The arrow is the only way back, so a state that removed the arrow could
 * not be inverted by clicking.
 *
 * `expanded` is a store field rather than a Solid signal because nothing in this
 * Solid build is reactive. Under Bun, solid-js resolves through the
 * "node"/"worker" export condition to dist/server.js, whose Show is a one-shot
 * ternary and whose signals do not drive re-renders. Measured: mount a tree, flip
 * a signal, flush, and nothing updates, for a bare Show, a boxed Show and a plain
 * `{cond && x}` alike. A signal would look like a working toggle and not be one.
 *
 * A store write does re-render, because that is what makes the host re-invoke
 * the slot's render function, which re-reads this field live. Same mechanism as
 * the quota numbers updating, and the only reactive path available here. The
 * arrow glyph is derived from this field inside the render function for the
 * same reason: it has to be recomputed on the re-render, not tracked.
 */
type PluginStore = {
  snapshots: Record<string, UsageSnapshot>
  expanded: boolean
}

/**
 * The command layer has to be registered from inside a rendered component.
 * Calling context.keymap.layer() directly in setup throws
 * "Keymap.Provider is missing", because setup runs outside the render tree
 * where the provider lives.
 *
 * It goes in the always-mounted "app" slot rather than alongside the sidebar,
 * so the command still works when the sidebar is hidden or the terminal is too
 * narrow to show it.
 *
 * No dialog and no close binding. An earlier version opened a popup duplicating
 * the sidebar, which was redundant and, because it bypassed the host's dialog
 * stack, unclosable. The host binds escape and ctrl+c to that stack, so a
 * plugin that opens a dialog any other way leaves the user with no way out.
 */
function CommandRoot(props: { context: any; run: () => Promise<void> | void }) {
  const dispose = props.context.keymap.layer(() => ({
    mode: "global",
    priority: 10,
    commands: [
      {
        id: "quota.toggle",
        title: "Collapse or expand Quota in the sidebar",
        group: "Quota",
        bind: "ctrl+g",
        palette: true,
        enabled: () => true,
        suggested: true,
        run: props.run,
      },
    ],
    bindings: ["quota.toggle"],
  }))
  onCleanup(() => {
    if (typeof dispose === "function") dispose()
  })
  return null
}

/**
 * Exported as a plain object rather than via a `Plugin.define` helper: the
 * published @opencode-ai/plugin package still ships the V1 plugin shape
 * (a function, no `define`), while the V2 runtime wants a default export
 * carrying `id` and `setup`. A plain object satisfies the runtime and needs no
 * dependency that cannot satisfy both.
 */
export default {
  id: "quota",
  setup(context: any) {
    console.log(`[quota] setup; location=${context.location?.directory ?? "-"}`)
    const config = normalizeConfig(context.options)
    const enabledProviders = PROVIDERS.filter((provider) => config.providers[provider.id].enabled)

    const initialSnapshots: Record<string, UsageSnapshot> = {}
    for (const provider of PROVIDERS) {
      initialSnapshots[provider.id] = emptySnapshot({
        state: "loading",
        detail: `connecting to ${provider.label}`,
      })
    }

    const [store, setStore] = context.storage.memory("quota", {
      initial: { snapshots: initialSnapshots, expanded: true } as PluginStore,
    })

    // Memory storage survives plugin reloads. A store created by an earlier
    // build may predate a provider, so seed any missing snapshot instead of
    // treating it as unconfigured later.
    setStore((draft) => {
      if (!draft.snapshots) draft.snapshots = {}
      for (const provider of PROVIDERS) {
        if (!draft.snapshots[provider.id]) {
          draft.snapshots[provider.id] = emptySnapshot({
            state: "loading",
            detail: `connecting to ${provider.label}`,
          })
        }
      }
    })

    let timer: ReturnType<typeof setInterval> | undefined
    let cycle: AbortController | undefined

    /**
     * Providers whose credential check failed in a way only the user can fix.
     * They are skipped on the timer and refreshed on expand, so a rejected key
     * does not get polled forever while a working provider keeps updating.
     */
    const paused = new Set<string>()

    const apply = (provider: QuotaProvider, next: UsageSnapshot) => {
      // Diagnostic only, and only useful when stdout is attached. The state is
      // also always on screen in the sidebar, which is the better surface.
      console.log(
        `[quota] ${provider.id} state=${next.state} windows=${next.windows.length} detail=${next.detail ?? "-"}`,
      )
      // Field-by-field, not a wholesale reassign. Both reach the slots;
      // mutation is kept because it is the form already proven to drive the
      // sidebar in the running client.
      setStore((draft) => {
        if (!draft.snapshots) draft.snapshots = {}
        const current = draft.snapshots[provider.id]
        if (!current) {
          draft.snapshots[provider.id] = {
            state: next.state,
            windows: next.windows,
            fetchedAt: next.fetchedAt,
            detail: next.detail,
          }
          return
        }
        current.state = next.state
        current.windows = next.windows
        current.fetchedAt = next.fetchedAt
        current.detail = next.detail
      })
    }

    const stopPolling = () => {
      if (timer) clearInterval(timer)
      timer = undefined
    }

    const startPolling = () => {
      if (timer) return
      timer = setInterval(() => void refresh(), config.pollMs)
    }

    async function refreshProvider(provider: QuotaProvider, signal: AbortSignal) {
      try {
        let token: string | null
        try {
          token = await resolveToken(provider.credentials, () => context.client.credential.list({}))
        } catch {
          // The credential store could not be read at all. That is not the same
          // as no credential existing, and answering it with /connect advice is
          // what points users at re-authenticating a working login. Keep polling
          // so the panel recovers on its own rather than freezing until the
          // next manual refresh.
          apply(
            provider,
            emptySnapshot({
              state: "retryable",
              fetchedAt: Date.now(),
              detail: "could not read the credential from OpenCode",
            }),
          )
          paused.delete(provider.id)
          return
        }
        if (!token) {
          apply(
            provider,
            emptySnapshot({
              state: "unconfigured",
              detail: `no credential found. ${provider.setupHint}`,
            }),
          )
          paused.add(provider.id)
          return
        }
        const next = await provider.read(token, signal)
        apply(provider, next)
        // A rejected credential or a missing subscription will not fix itself,
        // so stop asking instead of polling a dead endpoint every cycle. A
        // manual expand re-checks and resumes if that situation changed.
        if (next.state === "unauthenticated" || next.state === "notSubscribed" || next.state === "unconfigured") {
          paused.add(provider.id)
          return
        }
        paused.delete(provider.id)
      } catch {
        if (!signal.aborted) {
          apply(provider, emptySnapshot({ state: "retryable", fetchedAt: Date.now(), detail: "refresh failed" }))
        }
        paused.delete(provider.id)
      }
    }

    async function refresh(force = false) {
      cycle?.abort()
      const controller = new AbortController()
      cycle = controller
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      try {
        const active = enabledProviders.filter((provider) => force || !paused.has(provider.id))
        await Promise.all(active.map((provider) => refreshProvider(provider, controller.signal)))
        if (enabledProviders.some((provider) => !paused.has(provider.id))) startPolling()
        else stopPolling()
      } finally {
        clearTimeout(timeout)
        if (cycle === controller) cycle = undefined
      }
    }

    /**
     * Ctrl+G and the click handler on the header row. Expands or collapses this
     * plugin's own sidebar block; see PluginStore for why that is a store field
     * rather than a signal.
     *
     * It is a toggle and not a view. The sidebar already shows every window with
     * its percentage and reset countdown at all times, so a dialog would only
     * interrupt to restate what is on screen permanently, and a silent refresh
     * is indistinguishable from a dead key.
     *
     * Expanding also re-checks, which is what resumes polling after it stopped on
     * a rejected credential or a missing subscription. Collapsing does not, since
     * there is nothing on screen to be fresh. `next` is computed before the write
     * rather than re-read afterwards, because the store write is not guaranteed
     * to have landed by the time this returns.
     */
    const toggleExpanded = () => {
      const next = !store.expanded
      setStore((draft) => {
        draft.expanded = next
      })
      if (next) void refresh(true)
    }

    const snapshotOf = (provider: QuotaProvider) =>
      store.snapshots[provider.id] ??
      emptySnapshot({ state: "loading", detail: `connecting to ${provider.label}` })

    const hottest = (snapshot: UsageSnapshot): Window | undefined => {
      let peak = snapshot.windows[0]
      for (const window of snapshot.windows) {
        if (!peak || window.percentUsed > peak.percentUsed) peak = window
      }
      return peak
    }

    const visibleProviders = () =>
      enabledProviders.filter((provider) => snapshotOf(provider).state !== "unconfigured")

    /**
     * One-line summary shown beside the header while collapsed, in the same
     * role as the MCP block's "(2 active, 1 error)". The hottest window is the
     * one that decides when you get blocked, so it is the only number that
     * matters at a glance: ` (Weekly 87%)`. With two providers the short label
     * is prefixed, so the number is not ambiguous.
     *
     * Non-ok states get a short token instead of the diagnostic line, which is
     * a sentence and never fits in a header. The full text stays one click
     * away behind the expand.
     */
    const collapsedSummary = () => {
      if (enabledProviders.length === 0) return " (disabled)"
      const states = enabledProviders.map((provider) => snapshotOf(provider).state)
      const ok = enabledProviders.filter((provider) => snapshotOf(provider).state === "ok")
      if (ok.length === 0) {
        if (states.includes("loading")) return " (checking...)"
        if (states.length > 0 && states.every((state) => state === "unconfigured")) return " (setup needed)"
        if (states.includes("unauthenticated")) return " (auth failed)"
        if (states.includes("notSubscribed")) return " (no subscription)"
        return " (error)"
      }
      let peak: Window | undefined
      let peakProvider: QuotaProvider | undefined
      for (const provider of ok) {
        const candidate = hottest(snapshotOf(provider))
        if (candidate && (!peak || candidate.percentUsed > peak.percentUsed)) {
          peak = candidate
          peakProvider = provider
        }
      }
      if (!peak) return null
      const prefix = enabledProviders.length > 1 && peakProvider ? `${peakProvider.shortLabel} ` : ""
      return ` (${prefix}${peak.label} ${peak.percentUsed}%)`
    }

    /**
     * One footer entry per provider, each showing that provider's hottest
     * window. The footer is a second place the same numbers appear, so it
     * follows the sidebar's expansion and hides while collapsed.
     */
    const footerSummary = () => {
      const parts: string[] = []
      for (const provider of enabledProviders) {
        const snapshot = snapshotOf(provider)
        if (snapshot.state !== "ok") continue
        const peak = hottest(snapshot)
        if (peak) parts.push(`${provider.shortLabel} ${peak.percentUsed}%`)
      }
      return parts.length > 0 ? parts.join(" · ") : null
    }

    /**
     * One window as a three-zone line: label hard left, bar and percentage
     * centred, countdown hard right.
     *
     * space-between is the engine's own idiom for this. Yoga distributes the
     * free space between the children, so the first lands on the left edge
     * and the last on the right edge, and the middle ends up centred because
     * the two outer children are the same width: the label is padded to
     * LABEL_WIDTH and pad2 in status.ts holds every countdown at 7 columns.
     * Equal outer widths are what make the centring exact rather than
     * approximate, so LABEL_WIDTH and the countdown padding are load-bearing
     * here, not just cosmetic.
     *
     * A middle child of varying width still centres correctly, so the centre
     * group is never off-centre. But a varying width does break the outer
     * alignment: it changes the row's free space, which changes the size of
     * the space-between gap, and Yoga rounds those fractional gaps per row, so
     * a 100% row lands a column left of a 0% one. Pinning the middle to a
     * constant width makes the free space constant, every gap identical, and
     * the rounding the same on every row.
     */
    const windowRow = (window: Window) => (
      <box flexDirection="row" width="100%" justifyContent="space-between" alignItems="center">
        <text fg={context.theme.text.base}>{window.label.padEnd(LABEL_WIDTH)}</text>
        <text fg={context.theme.text.base}>
          {`${bar(window.percentUsed, BAR_WIDTH)} ${String(window.percentUsed).padStart(PERCENT_WIDTH)}%`}
        </text>
        <text fg={context.theme.text.muted}>{until(window.resetsAt)}</text>
      </box>
    )

    const providerBlock = (provider: QuotaProvider) => {
      const snapshot = snapshotOf(provider)
      return (
        <box flexDirection="column">
          {enabledProviders.length > 1 && (
            <text fg={context.theme.text.muted}>{provider.label}</text>
          )}
          <Show
            when={snapshot.state === "ok"}
            fallback={<text fg={context.theme.text.muted}>{snapshot.detail ?? snapshot.state}</text>}
          >
            <For each={snapshot.windows}>{(window) => windowRow(window)}</For>
          </Show>
        </box>
      )
    }

    const providerBody = () => {
      const visible = visibleProviders()
      if (enabledProviders.length === 0) {
        return <text fg={context.theme.text.muted}>No quota providers enabled.</text>
      }
      if (visible.length === 0) {
        return <text fg={context.theme.text.muted}>Quota: no credentials found. Run /connect.</text>
      }
      return (
        <box flexDirection="column">
          <For each={visible}>{(provider) => providerBlock(provider)}</For>
        </box>
      )
    }

    /**
     * The section header: a disclosure arrow, the bold label, an optional
     * collapsed summary, and the click target for all of it.
     *
     * `onMouseDown` rather than `onClick`, and the whole row rather than just
     * the glyph, because that is exactly what the host's own collapsible
     * sidebar sections do. OpenCode's MCP block puts `onMouseDown` on a
     * `<box flexDirection="row" gap={1}>` wrapping a `▼`/`▶` text and a bold
     * label. One column of arrow is not a hit target; the row is.
     *
     * A press toggles. There is no "only if the press and release land here"
     * check, because the host does not do that either, and a drag that starts on
     * this row and ends elsewhere is not something a user means as "collapse my
     * quota panel".
     *
     * The glyph and the suffix are plain strings read at render time rather
     * than tracked nodes, for the reason in PluginStore: only a re-render
     * updates them. The store write inside toggleExpanded is what causes that
     * re-render. Keeping the suffix an always-mounted `<span>` with an empty
     * string (instead of a conditional branch) also steers clear of the
     * reconciler's orphan-text throw documented on the slot below.
     */
    const headerRow = () => {
      const suffix = store.expanded ? "" : (collapsedSummary() ?? "")
      return (
        <box flexDirection="row" gap={1} onMouseDown={toggleExpanded}>
          <text fg={context.theme.text.base}>{store.expanded ? "▼" : "▶"}</text>
          <text fg={context.theme.text.base}>
            <b>Quota</b>
            <span style={{ fg: context.theme.text.muted }}>{suffix}</span>
          </text>
        </box>
      )
    }

    const disposables = [
      context.ui.slot({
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
        render: () => (
          <box flexDirection="column">
            {headerRow()}
            {store.expanded && providerBody()}
          </box>
        ),
      }),
      ...(config.footer
        ? [
            context.ui.slot({
              append: "home.footer.status",
              // Same expression form and the same reason: this slot's root is
              // itself the conditional, so there is no enclosing <box> to absorb
              // the throw. `summary` is read once, since the guard and the child
              // would otherwise each call footerSummary().
              render: () => {
                const summary = footerSummary()
                return <box>{summary && <text fg={context.theme.text.muted}>{summary}</text>}</box>
              },
            }),
          ]
        : []),
      context.ui.slot({
        append: "app",
        render: () => <CommandRoot context={context} run={toggleExpanded} />,
      }),
    ]

    void refresh(true)

    return () => {
      stopPolling()
      cycle?.abort()
      for (const dispose of disposables) {
        if (typeof dispose === "function") dispose()
      }
    }
  },
}
