# LBcat Development Guide (开发规范)

> **Read this before writing code.** [`AGENTS.md`](../AGENTS.md) holds the non-negotiable engineering
> principles (SOLID / high cohesion & low coupling, TDD/BDD-first, root-cause fixes, scope discipline) and the
> architecture quick-map — those are **not** repeated here. This file is the concrete development spec: the
> commands, structure, coding style, UI/theme rules, testing mechanics, i18n, and commit/PR workflow you follow
> while implementing. For deep internals see [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md).

## Commands

```bash
pnpm install              # install deps (preinstall enforces pnpm)
pnpm run dev              # dev build (source maps); load dist/ext/chrome as unpacked extension
pnpm run dev:noMap        # dev build w/o source maps (incognito)
pnpm run build            # production Rspack build
pnpm run pack             # package the extension (requires dist/scriptcat.pem)

pnpm test                 # all tests (Vitest)
pnpm test -- --run path/to/file.test.ts   # single test file
pnpm run coverage
pnpm run typecheck        # tsc --noEmit

pnpm run test:e2e:install # install Playwright Chromium (first run only)
pnpm run test:e2e         # Playwright (e2e/*.spec.ts, 1 worker)
pnpm run lint             # tsc --noEmit + eslint
pnpm run lint-fix         # tsc --noEmit + eslint --fix (also applies Prettier via eslint-plugin-prettier)
```

No standalone `format` script — formatting is part of `lint-fix`. Husky pre-commit runs `pnpm run lint-fix` and re-stages the files it touched.

After `pnpm run dev`, load `dist/ext/chrome` as an unpacked extension (Firefox: `pnpm run build:firefox`, then `dist/ext/firefox`). The browser hot-reloads page changes, but edits to `manifest.json`, `service_worker`, `offscreen`, or `sandbox` require reloading the extension.

For same-profile local browser automation, register a dedicated agent window and begin a task session first; see
[`backend/browser-control/README.md`](../backend/browser-control/README.md). Personal active tabs are outside the default
scope. The isolated E2E/scratch harness remains appropriate for extension verification without shared logins.

## Project Structure & Module Organization

Core entry points live in `src` (`service_worker.ts`, `content.ts`, `inject.ts`, `offscreen.ts`, `sandbox.ts`). UI pages are in `src/pages`, with shared UI in `src/pages/components` and state in `src/pages/store`. Reusable domain code is in `src/pkg`; app services are in `src/app`; templates are in `src/template`; assets and translations are in `src/assets` and `src/locales`. Workspace packages live in `packages`, including browser mocks and filesystem adapters. Unit tests are colocated as `*.test.ts`/`*.test.tsx` or placed in `tests`; E2E specs are in `e2e`.

### Path Aliases

`@App/* → src/*`, `@Packages/* → packages/*`, `@Tests/* → tests/*`

## Coding Style & Naming Conventions

Use strict TypeScript, React JSX runtime, 2-space indentation, semicolons, double quotes, trailing commas where valid, and a 120-column Prettier width. Prefer aliases from `tsconfig.json`: `@App/*`, `@Packages/*`, and `@Tests/*`. ESLint requires type-only imports, allows `_`-prefixed unused variables, warns on literal JSX text, and enforces `chrome.runtime.lastError` checks. Use `pnpm run lint-fix` for mechanical fixes.

### Language Conventions

- Comments in Simplified Chinese.
- Code-review responses in Chinese.
- UI default English (global users).
- Template literals: `${i}`, not `${i.toString()}`.

## UI

React 18 + Arco Design + UnoCSS + React Router. Pages in `src/pages/`.

- Use `tw-` UnoCSS utilities; avoid inline `style={{}}`.
- **Hover/focus visuals → CSS pseudo-classes (`hover:`, `focus:`)**, not React state. State is for data/logic.
- **Theme** (light/dark/auto, persisted as `lightMode`, state in `src/pages/store/AppContext.tsx`) — every UI change must work in both themes:
  - Arco vars (`var(--color-fill-1)`, `var(--color-text-1)`, `var(--color-border-2)`) — auto-adapt.
  - UnoCSS `dark:tw-*` (configured `dark: "class"`).
  - `body[arco-theme="dark"]` selector for custom CSS overrides.
  - No hard-coded colors.

## Testing

> The **TDD/BDD-first principle** (write failing tests before implementation; fix code not tests) lives in
> [`AGENTS.md`](../AGENTS.md) → *Engineering Principles*. This section is the mechanics.

Vitest + jsdom, 500ms timeout, isolation disabled. Chrome APIs mocked via `@Packages/chrome-extension-mock` (`tests/vitest.setup.ts`). `MockMessage` available for message-system tests.

- Write failing tests **before** implementation; co-locate `*.test.ts`/`*.test.tsx` next to source (or place in `tests`).
- BDD-style Chinese `describe`/`it` titles. Use `describe.concurrent()` / `it.concurrent()` where independent.
- Single file: `pnpm test -- --run path/to/file.test.ts`.
- 避免冗余测试 — 如果调用方测试已充分覆盖，可省略被调函数的独立单测。
- Playwright tests are `*.spec.ts` files in `e2e`; they run with one worker and retain failure artifacts. Run targeted tests while iterating, then run `pnpm run lint` plus the relevant full suite before a PR.

> To **verify a change works end-to-end without growing the suite** — drive the real built extension with a
> throwaway scratch script — see [`VERIFICATION.md`](./VERIFICATION.md). That is lightweight verification, not
> the committed test suite owned by this section.

## i18n

i18next, 7 locales (`src/locales/`: en-US, zh-CN, zh-TW, ja-JP, de-DE, vi-VN, ru-RU); extension strings in `src/assets/_locales/`. ESLint `react/jsx-no-literals: warn` enforces translation. For localization, edit `src/locales/<locale>/translation.json`; new locales must also be registered in `src/locales/locales.ts`.

**Before translating, read [`docs/translation/README.md`](translation/README.md)** — the translation/localization guide (terminology rules + per-locale `terminology-<locale>.md` specs).

## Security & Configuration Tips

`just audit` (also run by `.husky/pre-push`) is the local, non-mutating gate: `audit-deps` fails on prod npm advisories at high+ and on Go vulns in `backend/browser-control` (`govulncheck`), lists dev-only advisories without failing, and skips with a message when the registry is unreachable; `audit-secrets` runs `gitleaks dir .` with `.gitleaks.toml`. Allowlist entries go by rule id and path only, never by value.

Do not commit secrets, local certificates, build output, coverage, Playwright reports, test results, or local `.env` changes.

## Usage counts

Opt-in anonymous usage counts follow analytics `docs/adr/0001-native-usage-event.md`: slug `lbcat`; surface `extension`
with events `app-active` and `userscript-installed`; surface `cli` with events `app-active` and `command-completed`.
Both POST `{slug, surface, event, version, debug?}` to `https://growth.lbyte.app/public/native-event-v1` and ignore the
answer. Off by default; the allowlist (`NATIVE_EVENTS`) lives in the analytics repo, and the route answers 400 until it
lists these.

- Extension: `packages/native-usage/` is the product-neutral core (opt-in, daily stamp, sender, Firefox permission),
  built on injected deps so it holds no browser globals; `src/pkg/usage/` binds it to LBcat. `app-active` fires from the
  popup and options page, `userscript-installed` from the service worker (`service_worker/usage.ts`, new user installs
  only). The sender is a plain `fetch` to a route that allows any origin, so it needs no host permission. The Firefox
  manifest lists `technicalAndInteraction` as an optional data collection permission, and the options switch drives it.
- CLI: `backend/browser-control/internal/usage/` and `bctl usage on|off|status`. Debug is the default; release tarballs
  (`scripts/dist.sh`) set `usage.release=1`, so only they omit `debug: true`.
- Change the event names or fields only together with the ADR, the allowlist, the README section "Anonymous usage
  counts", `PRIVACY.md`, and the store disclosures.

## LBcat CLI releases

The Browser Control CLI ships separately from the extension, as GitHub release tarballs plus a formula in
`latentbyte/homebrew-tap`. `just cli-release` drafts the release and renders the formula; `--dry-run` prints the
`gh` commands instead. See "Releasing the CLI" in
[`backend/browser-control/README.md`](../backend/browser-control/README.md#releasing-the-cli).

## LBcat Firefox releases and updates

LBcat uses plain semantic release versions (`x.y.z`), without the old `-az` label or fourth `1900`
component. `pnpm run set-version 4.1.0` updates the package and source manifest versions and the Browser Control
`protocol.Version` the daemon and CLI report. Stable builds
ship without the built-in AI agent, like upstream, so the store listing covers everything the package does;
dev and beta builds keep it, and `SC_ENABLE_AGENT=true` turns it on for a stable build. The Chrome manifest
keeps `debugger` either way, for Browser Control screenshots and viewport emulation. The displayed
extension name is LBcat. Keep upstream identifiers for compatibility. The Firefox add-on ID is
`lbcat@latentbyte.com` since 4.35.6.

Branding: user-facing copy says LBcat, in `src/locales/*/translation.json`, `src/assets/_locales/*/messages.json`
(the beta and `-az` display names), page titles, the built-in agent prompt, issue templates and contributor docs.
Upstream identifiers stay as they are, because scripts and stored data depend on them: `scriptHandler: "ScriptCat"`
in GM_info and its type docs, `external.Scriptcat`, `scriptcat-*` userscript and bootstrap ids, the Dexie database
name, the `ScriptCat` cloud-sync directory and backup filenames, and upstream links (`scriptcat.org`,
`docs.scriptcat.org`, `learn.scriptcat.org`, `github.com/scriptscat/scriptcat`). `src/pages/branding.test.ts`
rejects the upstream name in locale copy, extension display names and the agent prompt.

The update notification opens the "What's new" section of https://latentbyte.com/products/lbcat, which lists
the notes in `release-notes/<version>/en-US.txt` once they are synced (internal `lb-release-notes` runbook).
LBcat runs no extension version check of its own; browsers and stores deliver updates.

The rest of that page (title, tagline, description, status) comes from
[`ops/lb-app-manifest.yaml`](../ops/lb-app-manifest.yaml). Edit the manifest, not the admin UI, and keep
shell commands in fenced `sh` blocks rather than inline code; `lb app plan` then `lb app apply` publish it.

LBcat's AMO listing is https://addons.mozilla.org/firefox/addon/lbcat/; 4.35.15 is the first version sent to the
listed channel (earlier versions were unlisted only, so the page is not public until it is approved). Listing metadata (slug,
categories, summary, description, links, license, reviewer notes) lives in
[`scripts/amo-metadata.json`](../scripts/amo-metadata.json) and is sent with every submission; the privacy
policy is set separately through the AMO `eula_policy` endpoint from `PRIVACY.md`. Maintainers follow
the internal Latent Byte extension publishing runbook for store submissions.

Ownership: the add-on is authored by the company "Latent Byte". The older add-on
`scriptcat@latentbyte.com` (unlisted, with a personal author attached) is retired in the repo; do not
release to it. The repo `.env` holds the company AMO API keys, and `scripts/amo-fetch.ts` exports `amoJwt` for
ad hoc AMO API calls. When `PRIVACY.md` changes, push it to the `eula_policy` endpoint; `just amo-submit`
does not send it.

Latent Byte extensions share their build layout, permission discipline, content-script UI and testing
conventions; this repo's specifics are the `justfile` recipes, `scripts/pack.js` (per-target manifest)
and the e2e suite. Keep new work in the same shape as the code around it, and update this section when a
convention changes.

Release configuration lives in [`scripts/firefox-release.json`](../scripts/firefox-release.json):

- Legacy public feed: https://dl.latentbyte.com/lb/exts/lbcat-updates.json
- Immutable signed downloads: https://dl.latentbyte.com/lb/exts/lbcat-<version>.xpi

AMO rejects `update_url` in listed packages and never accepts a version number twice across channels, so
each release is signed once, on the listed channel, and the Firefox manifests carry no `update_url`.
Releases up to 4.35.6 were signed unlisted with `update_url` pointing at the feed. Keep publishing approved
listed XPIs to the feed: those installs fetch the next one from it, and once on a listed build they update
through AMO. Never change the feed path: old installs keep checking it. Renaming an XPI changes its
download path, not its signed internal version.

Prepare packages:

```bash
pnpm run pack                 # dist/lbcat-<version>-{chrome,firefox,source}.zip; prunes artifacts older than 2 versions back
just mozilla-source           # only dist/lbcat-<version>-source.zip for Mozilla review
pnpm run build:firefox        # alternative unpacked Firefox build in dist/ext/firefox
```

`just amo-submit` packs and submits the Firefox zip with the source zip and listing metadata to the listed
channel, without waiting for review. Once Mozilla approves the version, `just amo-publish [version]` saves the
signed XPI unchanged as `dist/lbcat-<version>.xpi`, then runs `just stash-publish` (below). Both read
`WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` (AMO Developer Hub -> Manage API Keys) from the environment or the
gitignored `.env`, and refuse a version that already has a signed XPI. Manual feed commands (Node 22.18+):

```bash
pnpm --silent firefox:updates init > dist/lbcat-updates.json
pnpm --silent firefox:updates generate /path/to/lbcat-4.1.0.xpi > dist/lbcat-updates-4.1.0.json
pnpm --silent firefox:updates check
# also check a staged public feed before promoting it
pnpm --silent firefox:updates check https://dl.latentbyte.com/lb/exts/lbcat-updates-4.1.0.json
```

`init` creates an empty feed, suitable before the first signed build. `generate` derives the exact
version, SHA-256, and Gecko compatibility from the package; it requires the configured ID, plain `x.y.z`
version, and signature metadata, and rejects an `update_url` other than the feed. `check` is read-only:
it follows HTTPS redirects and checks JSON/XPI MIME types, every download hash, version, identity, feed URL,
and compatibility.
Signature metadata is a prerequisite check; Firefox verifies actual Mozilla signing trust.

Publish explicitly through LB Stash in the existing `lb` namespace / `exts` folder. `just stash-publish`
(`--dry-run` prints the plan only) performs steps 1-4 below except the native upgrade test: it uploads every
signed `dist/lbcat-<version>.xpi` missing from Stash, and when the newest XPI on Stash is ahead of the live feed,
it stages, checks, and swaps in that version's feed. Rerunning after an interruption resumes from Stash state.

1. Serialize releases. Upload the signed XPI as `lbcat-<version>.xpi`, public, with MIME type
   `application/x-xpinstall`. Refuse existing versioned names; never replace released XPI bytes.
2. Upload the generated feed as `lbcat-updates-<version>.json`, public, MIME `application/json`.
   Run the staged `check` command above; it verifies the immutable artifact before promotion.
3. Describe then call Stash's `swap-entry-names` operation with the staged and current feed entry IDs
   and their exact current names. Both must be available public files in the same folder. This atomically
   promotes the staged file to `lbcat-updates.json` and retains the previous feed under the staged name.
4. Run `check` at the permanent URL. Test a native Firefox upgrade between two signed releases before
   claiming end-to-end update installation works. An empty feed only proves endpoint availability.

Use the authenticated `lb` CLI with `LB_API_BASE_URL=https://dl.latentbyte.com`; describe live
`create-upload`, `complete-upload`, and `swap-entry-names` operations before mutations. Upload intents
are sink-only: reserve using `--sink` to a new owner-only file outside this repository, transfer raw bytes
with the returned method/headers before expiry, then complete using the Stash entry ID. Preserve
uncertain uploads for idempotent completion. Never put private presigned URLs in the feed.

References: [Mozilla update manifests](https://extensionworkshop.com/documentation/manage/updating-your-extension/)
and [self-distribution](https://extensionworkshop.com/documentation/publish/self-distribution/).

## Commit & Pull Request Guidelines

Commits must be single-purpose and **start with a gitmoji emoji** — use the actual emoji character, not the `:code:` text form, for example `git commit -m "🐛 fix template matching"` or `git commit -m "✨ add script filter"`. The leading emoji drives release changelog grouping (see the `release` skill), so pick the one that matches the change:

| Emoji | Use for |
|---|---|
| ✨ | New feature |
| 🐛 / 🚑 | Bug fix / urgent hotfix |
| ⚡️ | Performance improvement |
| ♻️ | Refactor / compatibility |
| 🎨 / 💄 | Code structure / UI & styling |
| 🔒 | Security |
| ⬆️ | Dependency bump |
| ✅ | Tests |
| 📄 | Docs |
| 🔧 / 👷 / 💚 | Config / CI / CI fix |
| 🔖 | Release / version bump |

Work from a feature branch or fork and open PRs against `main`. Chinese PR titles are preferred for changelog generation.

Use `.github/pull_request_template.md` (checklist + description + screenshots). Include a problem/solution summary, linked issues (`close #123` / `fix #123`), test results, and screenshots or recordings for UI changes.

**Review policy**: review **all** modified files (including `.md`/`.json`); PR description is context only — judge from the diff. Verify every code path touched.
