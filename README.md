# opencode-cpa-quota

OpenCode V2 plugin (server + TUI + GUI): shows subscription quotas (Claude, Codex) from a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) instance in the TUI prompt footer and the GUI composer.

Requirements: OpenCode V2 and CLIProxyAPI v8.0.58 with the standalone [quota-api](https://github.com/kurbezz/cpa-plugin-quota-api) CPA plugin. Its CPA config needs `plugins.configs.quota-api.quota-api-keys: [...]`; the key you put there is `CPA_QUOTA_KEY`. No CPA patch or quota-routing plugin is required.

## Architecture

- **Base** (`src/base.ts`, `src/server.ts`): generic and source-agnostic. Polling timer, 30 s result cache (`force` skips it), in-flight dedupe, per-account backoff (5 min doubling to 30 min, or `Retry-After`), per-provider min interval, and persisted state (keys `source:provider:key`; legacy `provider:auth_index` keys migrate to `cpa:`). It publishes snapshots over RPC (`cpa-quota`: method `get`, event `changed`; contract in `src/rpc.ts`). The snapshot carries `accounts` (each with a stable `id`, `source:provider:key`: two subscriptions can have one name), `providers` (metadata of all registered sources) and `rejected` (e.g. `cpa: invalid key (401)`).
- **Sources** (`src/source.ts`, public as `opencode-cpa-quota/source`): a `QuotaSource` lists accounts and fetches quotas for them; sources are independent (one failing never blocks another). The registry lives on `globalThis`, see below.
- **Built-in CPA source** (`src/sources/cpa/`): the CLIProxyAPI implementation (quota route client, Claude/Codex parsers). The server plugin registers it when both the URL and key are present.
- **TUI plugin** (`tui.tsx` → `src/tui.tsx`) only displays: it calls `get` once, listens to `changed`, and `/quota` calls `get({ force: true })`. If the server plugin isn't loaded, the footer shows `quota: n/a`.
- **GUI plugin** (`gui/plugin.toml`, `gui/init.ts`) is a Psychoscript plugin for OpenCode Desktop: a strip at the bottom of the window, a report dialog and the `/quota` command. It calls the same RPC, listens to `changed`, and also reads the snapshot every 5 minutes as a fallback. Desktop loads only the `gui/` folder, so the helpers shared with the TUI (`format.ts`, `snapshot.ts`) live there.

The env vars below are read by the server plugin (the OpenCode server process).

## Install

The package exposes `./server`, `./tui`, and `./gui-experimental` entries. Add it to `plugins` in `opencode.json(c)`; the CLI picks up the `./tui` entry automatically:

```json
{ "plugins": ["github:dot-opencode/quota-plugin#release"] }
```

The `release` branch points at the latest tagged source. A local checkout path works too.

Without the server entry the footer shows `quota: n/a`. Server options (`url`, `refreshSec`) go into the same entry: `{ "package": "...", "options": { ... } }`.

For a local checkout, run `bun install` in the plugin dir (dev deps only; Solid/OpenTUI come from OpenCode at runtime).

## Env

- `CPA_URL` (required unless the `url` option is set) — base URL of the CLIProxyAPI server, e.g. `https://cpa.example.com`.
- `CPA_QUOTA_KEY` (required) — one of the keys in `plugins.configs.quota-api.quota-api-keys`.

Plugin options: `url` (overrides `CPA_URL`), `refreshSec` (default 300, minimum 30). Without a URL or key the footer shows `quota: set CPA_URL and CPA_QUOTA_KEY`.

Both providers come from one request per poll:
`GET {url}/v0/resource/plugins/quota-api/quota` with `Authorization: Bearer <CPA_QUOTA_KEY>`.
The response contains `claude` and `codex` arrays. Each entry has
`{ auth_index, email?, label?, usage?, error?, retry_after_ms?, fetched_at? }`.
Accounts are keyed by `auth_index`; `usage` is raw provider JSON from Claude
`/api/oauth/usage` or Codex `wham/usage`. Claude windows and extra usage are parsed
locally; retained values are marked stale on refresh errors or when `fetched_at`
is more than 15 minutes old. `401` shows `CPA quota key rejected (401)`;
`404` means the `quota-api` plugin must be installed/enabled and its
`quota-api-keys` configured. Polling continues normally in both cases.
When a Codex entry carries an `error` (e.g. 429), its last
known values stay on screen, and that account is retried after 5 min, doubling up to
30 min (or `retry_after_ms`, if longer). `/quota` skips the 30 s result cache but
respects these pauses. This state is persisted in
`${XDG_CACHE_HOME:-~/.cache}/opencode-cpa-quota/state.json` and re-read before each
refresh, so restarts and other processes sharing the file see the same pauses.
The server loads the plugin many times (each copy gets its own module instance), so all
mutable state lives in one store on `globalThis[Symbol.for("opencode-cpa-quota.state")]`:
one poller and one timer per process, regardless of the number of projects or copies.

When migrating from `five-hour-quota-router`, install the standalone CPA plugin
and copy the quota key to `plugins.configs.quota-api.quota-api-keys` first.
`CPA_URL` and `CPA_QUOTA_KEY` do not change. This client no longer reads the old
route or its Claude router-status format. The new CPA plugin owns provider
refresh caching and pauses; `retry_after_ms` is the delay before another quota
fetch, not the time until inference quota resets.

## Custom sources

Other OpenCode plugins can add their own quota providers. A source implements `QuotaSource` from `opencode-cpa-quota/source`:

- `id`, `providers` (`ProviderMeta[]`: `id`, optional `name`, `providerIDs`, `modelPrefixes`, `modelPattern`, `logo` (absolute png path), `backoff`; `backoff: false` makes the base skip backoff and min-interval filtering for that provider);
- `listAccounts()` → `AccountRef[]` (`provider`, stable `key`, display `account`, optional `label` and `data`). Accounts of one name are shown as `name (label)`, or numbered when the labels don't tell them apart;
- `fetch(refs)` → `Map<ref.key, FetchResult>`: either quota data (`plan?`, `windows`, ...) or `{ error, retryAfterMs? }`. A missing key counts as an error. Accounts that are in backoff are not passed to `fetch`;
- optional `fatal(e)`: return a message for errors that must stop polling the source (e.g. a bad key); it appears in `snapshot.rejected` as `<id>: <message>` until a forced refresh succeeds.

Minimal plugin, in its own package:

```ts
import { Plugin } from "@opencode/plugin"
import { registerQuotaSource } from "opencode-cpa-quota/source"

export default Plugin.define({
  id: "my-quota",
  setup: async () => {
    const unregister = registerQuotaSource({
      id: "my-service",
      providers: [{ id: "myservice", name: "My Service", providerIDs: ["myservice"], modelPrefixes: ["my-"] }],
      listAccounts: async () => [{ provider: "myservice", key: "main", account: "me@example.com" }],
      fetch: async (refs) =>
        new Map(refs.map((r) => [r.key, { windows: [{ label: "5h", remainingPct: 80 }] }])),
    })
    return unregister // cleanup
  },
})
```

Registering a source with an existing id replaces it. The registry is stored on `globalThis[Symbol.for("opencode-cpa-quota.state")]`, so registration works even when your plugin and this one load separate module copies. The base polls as soon as a source is registered and drops its accounts when it is unregistered.

## Usage

The TUI footer and the strip at the bottom of the Desktop window show remaining quotas for all providers. The current model's provider comes first and lists every account. Each other provider shows its most-depleted account.
Run `/quota` or use the command palette to open the full report and refresh the data.

## Desktop / Web UI

For Desktop, list the plugin in your global `opencode.json(c)`, not just `cli.json`. The bottom strip shows Claude and Codex icons with color-coded percentages. Click it to see each account's quotas and reset times. Choose **Refresh** in the dialog to update them.

Needs OpenCode Desktop with GUI plugin contract 1.22 or newer (checked on 2.6.7). Older Electron-based Desktop versions need plugin version 0.6.2. Desktop asks you to enable the plugin on first run and again after each update; it requests only the `server-rpc` capability. The web UI does not load third-party GUI plugins.

There is no build step: Desktop runs the TypeScript in `gui/` directly. To try a checkout, run `opencode-desktop --plugin-dir ./gui`.

## Dev

`bun install`, then `bun test` and `bun run typecheck` (CI runs both).

Release: bump `version` in `package.json` and `gui/plugin.toml`, then push a `v<version>` tag. The workflow checks the tag, typechecks and tests the source, publishes a GitHub release, and force-updates the `release` branch to the tag.

## License

MIT
