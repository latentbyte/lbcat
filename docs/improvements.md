# Improvement rounds

Ranked findings from bounded review-and-improve rounds, newest first. Done items carry their commit; items below
the cutline carry a recommended action. Read this before a new round so it does not repeat work.

## 2026-12-12: bug-only pass over the CLI status output and the popup site search

Lens: bugs and broken functionality, with product-page conversion allowed. Bugs were reproduced first: the
`daemon status` case was confirmed by the command's own output shape, the popup case by failing assertions in the
new `script-search.test.ts`.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | `daemon status --json` printed the plain `daemon: not running` line, so a caller parsing JSON got a parse error, and the text form left the user with no next step | `cmd/browser-control/cmd/daemon.go` `daemonStatusCmd` called `fmt.Println` and returned nil for both failure paths | medium: the documented `--json` status check breaks exactly when it is needed | s | done 8212a04e |
| 2 | The popup's "find scripts for this site" link kept only the last two labels, so `example.co.uk` became `co.uk` (a different site) and `192.168.1.5` became `1.5` | new `script-search.test.ts` cases failed before the fix (`by-site/co.uk`, `by-site/1.5`) | low-medium: the search page targets the wrong site on second-level suffixes and on IPs | s | done f3b8c768 |

Below the cutline:

3. `navigateTab` waits for a fresh `loading` event, so an action that starts while the tab is already loading can
   report `LOAD_TIMEOUT` after the page finished. Recommended: reproduce with a slow page first, then seed the
   loading flag from the tab's `status` (carried over from the 2026-12-07 round).
4. `daemon stop` with a stale PID file reports "sending SIGTERM to <pid>: no such process", which reads like the
   daemon was signalled. Recommended: check `FindProcess` result on Linux/macOS with `Signal(0)` and say the PID
   file is stale. Low impact, no report of it.
5. `startKeepAlive` in the install page calls `TempStorageDAO().update` every 30s; once the temp record is gone
   that rejection is unhandled. Recommended: leave it unless console noise shows up in a real install session.
6. The popup search also maps `foo.github.io` to `github.io`, since there is no public-suffix list in the tree.
   Recommended: only worth adding a suffix list if users report it.

## 2026-12-07: bug-only pass over domain rules, native host errors and the tip row

Lens: reliability and security, bug-only bar. Scope was the 4.35.78 to 4.35.97 changes (domain rules, Firefox
native host errors, the Browser Control tip row). Evidence comes from reading the code and from failing tests in
`native-messaging.test.ts`.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | `page.fetch` checked only the tab's own URL, so an agent on an allowed page could send a cookie-bearing request to a blocked host and read the response; a redirect onto a blocked host also returned its body | `native-messaging.ts` `"page.fetch"` called only `assertNativeTab`; the new tests got data instead of `DOMAIN_BLOCKED` | high: bypasses the user's domain rules | s | done c1326402 |
| 2 | A bare IPv6 rule such as `fe80::1` parsed as host `fe80` with port 1 and was saved as a working rule that blocked nothing | `domain-policy.ts` `parseDomainRule` stripped `:1` as a port; new case in `domain-policy.test.ts` returned a pattern | low: the user believes a host is blocked when it is not | s | done 4f888340 |
| 3 | A paused (human takeover) task lost its tabs once its lease ran out: resume failed with `SESSION_EXPIRED` and another agent session could take the tab, although expired paused records were kept on purpose | `agent-window.ts` `session()`, `owner()`, `listSessions`, `indicators` checked raw `expiresAt`; new `agent-window.test.ts` case got the tab from another session | high: breaks human takeover after 15 minutes | s | done 67a256fb |
| 4 | `resumeSession` and `renewSession` required a registered agent window, so a paused popup handoff task could not be resumed when no agent window existed | `agent-window.ts` both called `registration()`; new `agent-window.test.ts` case threw `AGENT_WINDOW_MISSING` | medium: the popup's resume fails for handoff-only users | s | done 66c09f44 |
| 5 | A lease that ended while the service worker slept left the "Agent" border and Stop pill on the page after the worker woke, because `resume` reset only badges | `tab-indicator.ts` `resume` never called `setOverlay`; new `tab-indicator.test.ts` cases saw no clear | medium: a stale Stop pill suggests an agent still holds the tab | s | done 72170cf6 |
| 6 | After a browser restart, tab handoff, the popup access view and `session end --close-tabs` trusted the persisted agent-window tab IDs before the marker was re-verified, so a personal tab that reused an old work-tab ID got no handoff grant, and could be closed when an old task ended | `agent-window.ts` `handoffTab`, `tabAccess`, `closeSession` read `eligibleTabIds` without the check `agentTabs` uses; new `agent-window.test.ts` cases closed tab 103 and skipped the grant | high: closing a personal tab loses user work | s | done (this commit) |

Below the cutline:

7. An agent tab that lands on a blocked page through a click cannot `page.goto` away, because `assertNativeTab`
   runs first. Recommended: keep it. It matches the documented "stop working on it" rule; closing the tab works.
8. Grants and allow-once are keyed by host without the port, so granting `localhost:3000` also passes
   `localhost:5432` on that tab. Recommended: key by host and port if users ask for per-port rules. Low impact.
9. Tab grants survive a release or handoff of the tab to another session until the tab closes. Recommended: product
   decision. The popup labels the grant "for this tab", which matches the current behavior.
10. A redirect from `page.fetch` onto a blocked host is caught only after the request was sent. Recommended: keep the
   post-check. A real pre-check needs a declarativeNetRequest or webRequest redesign.
11. `navigateTab` waits for a fresh `loading` event; a tab already loading when the action starts can report
   `LOAD_TIMEOUT` after it loaded. Recommended: seed the loading flag from the tab's status; reproduce first.

## 2026-12-04: new user, product page to a working extension plus CLI

Lens: first-run UX of the CLI (install, first command, error states). Evidence came from running a fresh build of
`browser-control` with an empty `XDG_STATE_HOME` and a throwaway `HOME`. The settings status card, `doctor`, the
READMEs and the release build were left alone: approved and pending pushes already change them.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Every command without a daemon said to run `browser-control daemon start`, which runs in the foreground and never returns | `internal/cli/client.go` `Connect`; the suggested command held the terminal until killed | high: the first hint a new user follows hangs their shell | s | done 7007bb0d |
| 2 | "no browsers connected" had no next step on `tabs`, `session`, `page`, `agent-window`, `script`, `browsers` | `cmd/browser-control/cmd/root.go` `resolveBrowser`, `pkg/browsercontrol/client.go` `browserTargets` | high: the most likely error right after install | s | done 380a4d6e, 4647211a |
| 3 | `install` with no browser profile printed "no browsers detected" and exited 0; a good install never said to restart the browser or run doctor | `cmd/browser-control/cmd/install.go` `RunE` tail | medium: manifests written but the browser never loads them until restart | s | done 047436be, f49ba222 |

Below the cutline:

4. `daemon status` with no daemon prints "daemon: not running" and exits 0 with no next step. Recommended: reuse the
   no-daemon hint once the pending daemon-version push lands, since it changes the same command.
5. `install --help` and the `--extension-id` flag text spell the product "LBCat". Recommended: change to "LBcat" in a
   copy pass that also covers the localized READMEs, after the Linux setup push lands.
6. `just install` (backend justfile) now fails on a machine with no browser profile, since `install` exits 1
   there. Recommended: keep it; a dev install with nothing to register should be loud.
7. `daemon start --background` forks without a new session and drops the daemon's stderr, so a crash on start leaves
   no log. Recommended: start the child with `Setsid` and log to `StateDir()/daemon.log`, which `doctor` already
   points users at.
