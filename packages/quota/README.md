# opencode-quota

OpenCode TUI plugin showing your subscription quota against the windows that
gate you, in the sidebar and the home footer.

Two providers ship today: **OpenCode Go** and **Command Code** (GOAT and other
capped plans). The panel is one collapsible block, with a provider subheader only
when more than one provider is active.

```
▼ Quota
OpenCode Go
Rolling    ░░░░░░░░░░   0%     2h 18m
Weekly     ███████░░░   87%    30h  0m
Monthly    ██████████ 100%   16d 16h
Command Code
Rolling    ░░░░░░░░░░   6%     4h 34m
Weekly     █░░░░░░░░░   7%     6d  4h
Monthly    ░░░░░░░░░░   3%     29d  4h
```

The header is bold like the built-in MCP section. Each row is one window: the
label hard left, the bar and percentage centred, the reset countdown hard right.

Click the header row to collapse or expand the block, the same way the built-in
MCP sidebar section works, or press `Ctrl+G`. The command palette carries the
same action. There is no slash command. The block starts expanded. The header
stays on screen when collapsed, with the hottest window beside it as a summary,
so there is always something to click back:

```
▶ Quota (Go Weekly 87%)
```

Expanding also re-checks, which is what resumes polling after a rejected
credential or a missing subscription stopped it.

That needs mouse support, which OpenCode enables by default. Set `"mouse": false`
in `~/.config/opencode/tui.json` and the click target goes away, leaving `Ctrl+G`
as the only way to toggle.

The footer shows one entry per active provider, each using that provider's
hottest window: `Go 87% · CC 7%`. It follows the sidebar's expansion, so it hides
while the block is collapsed.

## Providers

### OpenCode Go

The endpoint reports a percentage per window directly. The three windows are the
ones that gate the plan: rolling 5-hour, weekly, and monthly. No currency math is
done here.

### Command Code

Command Code reports credit balances for the rolling and weekly windows, not a
monthly window. The plugin derives the monthly percentage from the remaining
credit balance against a pool inferred from the 5-hour cap, because the 5-hour
cap is 20% of the pool and the weekly cap is 50%. GOAT advertises "up to $100",
but the real pool depends on the model mix, so the advertised figure is never
hardcoded.

The 5-hour and weekly countdowns come from the API's `resetAt` timestamps. The
monthly countdown comes from the subscription's `currentPeriodEnd`. If the
subscription call fails, the monthly countdown reads `unknown` while the other
two rows keep updating.

A plan with no caps (pay-as-you-go) has no quota windows and reports that rather
than drawing zeroes. Extra purchased or free credits are not added to the pool,
so the monthly bar tracks the plan pool, not total purchased headroom.

## Credentials

The plugin reuses the credential OpenCode already holds. No separate Console
service-account key is needed.

### OpenCode Go

Run `/connect` in OpenCode and pick **OpenCode Go**, or
`opencode auth login -p opencode-go`. Resolution order:

1. `OPENCODE_API_KEY` in the environment
2. OpenCode's credential store, through the client the host hands the plugin
   (`credential.list`, the `GET /api/credential` route), under `opencode-go`,
   then the legacy `opencode` id
3. OpenCode 1's `auth.json`, under the same ids, as a fallback for hosts that
   expose no client

### Command Code

Run `/connect` in OpenCode and pick **CommandCode**. Resolution order:

1. `CMD_API_KEY` in the environment
2. `COMMANDCODE_API_KEY` in the environment
3. OpenCode's credential store under the `commandcode` id

There is no `auth.json` fallback. Command Code's own
`~/.commandcode/auth.json` belongs to the CLI, not OpenCode, and is not read.

## Install

There is no one-line installer yet. `opencode plugin add` cannot reach a package
that lives in a subdirectory of a larger repository, so clone and place the
folder yourself.

```sh
git clone --depth 1 https://github.com/kevin940726/agent-skills.git
```

Then copy `packages/quota` into the global plugins directory:

```sh
cp -r agent-skills/packages/quota ~/.config/opencode/plugins/quota
```

On Windows the path is `%USERPROFILE%\.config\opencode\plugins\quota`.

Add `./plugins/quota` to `cli.json` so the provider toggles apply. A copy under
the global plugins directory is discovered automatically, but discovery carries
no plugin options, so the defaults are used. The explicit `cli.json` entry is the
supported path.

Restart the TUI, or run `opencode reload` after editing `cli.json`.

Install it in exactly one place. Two registrations, whether a global copy and a
registered checkout or two checkouts, both declare the id `quota`, and the
second fails with `Duplicate plugin ID: quota` while the first silently keeps
serving, so edits to the one you are working in stop taking effect with nothing
to indicate why.

If you are upgrading from `go-usage`, remove the old copy before registering
this one. The ids differ, so leaving both installed renders two panels.

### Registering a local path instead

This is a TUI-only plugin, so it is configured in `cli.json`, not
`opencode.json`. If you keep a checkout, point `cli.json` at it:

```jsonc title="~/.config/opencode/cli.json"
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["./plugins/quota"]
}
```

Relative paths resolve from the config file holding the entry. For a checkout,
use an absolute path.

### Configuring providers

Providers are toggled through plugin options in `cli.json`:

```jsonc title="~/.config/opencode/cli.json"
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "./plugins/quota",
      "options": {
        "providers": {
          "opencode-go": { "enabled": true },
          "commandcode": { "enabled": true }
        },
        "pollMs": 300000,
        "footer": true
      }
    }
  ]
}
```

The TUI part does not receive `opencode.json` plugin options, so `cli.json` is
the only supported place for these toggles.

Both providers default to enabled. A provider with no resolvable credential is
hidden, so an unconfigured provider does not occupy the sidebar. `enabled: false`
hides a provider even when it is connected. If neither provider has a credential,
the block shows one `Quota: no credentials found` line instead of disappearing.

`pollMs` is clamped to 30 seconds or more. `footer` controls the home footer
summary. Unknown keys and unknown provider ids are ignored.

## Behavior

- Polls every 5 minutes while at least one provider has a usable credential.
- A rejected credential or a missing subscription pauses only that provider.
  Other providers keep polling, and expanding the block re-checks everything.
- A provider that cannot be read at all is reported as retryable and keeps
  polling. Only a store that answers and holds no matching credential is treated
  as "no credential found", so an unreadable credential is never mistaken for a
  missing one.
- One provider's failure never blanks another provider's rows. The failed
  provider gets one diagnostic line under its subheader.
- Every request sets `redirect: "error"`, so a bearer header can never be
  forwarded to another origin.
- Tokens are stripped from error text before it is displayed.
- State is held in memory only. Nothing is written to disk.

## The endpoints

### OpenCode Go

`GET https://opencode.ai/zen/go/v1/usage`, on the same surface as the Go
inference routes. It is not in the published docs, so the response shape is
treated as a contract to validate rather than a guarantee: the plugin checks
every field and degrades to a readable message instead of rendering garbage.

A 403 carrying `EntitlementError` is reported as "not subscribed" rather than as
a generic failure, so a missing subscription is not mistaken for a bad key.

Deliberately not used: `GET https://opencode.ai/console/api/go/status`, which the
Console calls for its own billing page. It reports the same three windows but as
`usedMicroCents` and `limitMicroCents`, so the percentage would have to be
derived here, and the server's rule is `floor(used / limit × 100)`. The usage
endpoint hands over the number directly.

### Command Code

Three undocumented `/alpha` routes on `https://api.commandcode.ai`:

| Route | Use |
|---|---|
| `GET /alpha/whoami?limits=1` | Resolve the org id, when the account belongs to one |
| `GET /alpha/billing/credits` | Rolling and weekly `used` / `cap`, plus `monthlyCredits` |
| `GET /alpha/billing/subscriptions` | `planId` and `currentPeriodEnd` |

`orgId` is added to the billing routes only when `whoami` returns an org. The
requests send `User-Agent: cli`, because Cloudflare rejects bot-looking agents
with a 403 and `browser_signature_banned`. That 403 is reported as its own state,
not as a bad credential.

`GET /alpha/usage/summary` exists and reports requests, tokens, and spend, but it
is not used: none of those are quota, and the panel only renders windows.

These routes are alpha and undocumented. A 404 is reported as an unavailable
route, and a changed shape is reported as a changed contract. Neither is ever
rendered as a zero-quota bar.

## Development

Source lives in this repo, not in `node_modules`.

```sh
cd packages/quota
npm install
npm test        # node --test, no extra runner
npm run build   # tui.tsx -> tui/index.js
```

`npm run build` is required after changing `tui.tsx`. The `./tui` export points
at the compiled `tui/index.js`, because raw JSX has no DOM output until the Solid
transform runs. This package has no server part; everything lives in the TUI
entry.

`@opentui/*` and `solid-js` are declared as dependencies so npm installs them
when this package is installed from GitHub, but `build.tui.mjs` keeps them
external. The host owns the renderer instance, and bundling a second copy of
Solid produces "No renderer found" at render time.

`tui/index.js` is committed on purpose. Installing from GitHub does not run a
build, so shipping the compiled entry is what makes a fresh install work. If you
edit `tui.tsx`, rebuild and commit it, otherwise consumers keep the old artifact.

Test it in place by registering the local path in `cli.json`:

```jsonc title="~/.config/opencode/cli.json"
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["/absolute/path/to/agent-skills/packages/quota"]
}
```

Run `opencode reload` after editing `cli.json`. A `tui.tsx` change also needs
`npm run build` before the client can pick it up.

## Credits

The credential-resolution approach and the Go `EntitlementError`
disambiguation follow [opencode-quota](https://github.com/slkiser/opencode-quota)
(MIT), which solved OpenCode Go quota for OpenCode 1 first. Its published v4 does
not load on OpenCode 2, which is why this exists.

The Command Code routes and response shapes follow the `command-code` CLI and the
prior art in [opencode-multi-usage](https://github.com/Bugg4/opencode-multi-usage)
and [OpenUsage](https://openusage.sh/docs/providers/command-code/).

## License

MIT
