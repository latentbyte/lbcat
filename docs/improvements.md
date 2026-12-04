# Improvement rounds

Ranked findings from bounded review-and-improve rounds, newest first. Done items carry their commit; items below
the cutline carry a recommended action. Read this before a new round so it does not repeat work.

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
