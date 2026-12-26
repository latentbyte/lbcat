<h1 align="center">
<img src="./src/assets/logo.png"/><br/>
LBcat
</h1>

<p align="center">An open source userscript manager you can run from the terminal, and browser control for coding agents.<br/>For Firefox, Zen, Chrome, and other Chromium browsers.</p>

<p align="center">
<a href="https://addons.mozilla.org/firefox/addon/lbcat/"><b>Add to Firefox</b></a> &middot;
<a href="https://chromewebstore.google.com/detail/lbcat/kahoajflpencacfboacdkmhldlehmbpa"><b>Add to Chrome</b></a> &middot;
<a href="#2-cli-daemon-and-native-host"><b>Install the CLI</b></a>
</p>

LBcat runs Tampermonkey-compatible userscripts. Add its command line tool, `bctl`, and your terminal, editor, and coding
agents can work with the browser you already use, with your logins. Add the extension and
[allow user scripts](#allow-user-scripts) first, then:

```sh
brew install latentbyte/tap/lbcat
browser-control install          # then restart the browser
mkdir -p ~/my-scripts
bctl script watch ~/my-scripts   # installs each .user.js on save
```

![bctl lists tabs and installs a saved userscript, which runs on the page next to it](./docs/reviews/chrome-store-shots/lbcat-shot-4-tab-cli-script-push.png)

- **Userscripts from disk.** Write scripts in TypeScript or plain JavaScript, build them to `.user.js`, and
  `bctl script watch` installs each build in the browser as soon as it is saved. No copy and paste, no install dialog.
  The [command line guide](./docs/guides/userscripts-from-the-command-line.md) walks through it and compares it with
  Tampermonkey and Violentmonkey.
- **Browser control for agents.** Claude Code, Codex, or any tool that can run shell commands uses `bctl` to open
  tabs, read pages, click, type, and take screenshots, inside one agent window you hand it. Your other tabs stay out
  of reach.
- **A CLI for your tabs.** `bctl human tabs` lists, focuses, and closes tabs across every window, as plain text or
  JSON, for scripts, launchers, and tab switchers.

Scripts not running? Browsers block userscripts until you [allow them](#allow-user-scripts).

LBcat is a fork of [ScriptCat](https://github.com/scriptscat/scriptcat). All three jobs need a native bridge between a
local program and the extension, which upstream ScriptCat does not include, so we added it and ship our own signed build.

Status: free and open source. Tested on macOS. Linux should work: the tools install with Homebrew or build from
source there, and desktop notifications work through `notify-send`, but we have not tested any of this on a Linux
desktop yet. There is no Windows support yet.

## Why use it

- **Your real browser.** No separate profile and no logging in again. The agent sees the sites the way you do.
- **A scoped agent window.** You designate one window for agents. Commands never fall back to your personal window,
  and a personal tab is only reachable when you grant that exact tab.
- **Task sessions and tab leases.** Each task gets its own session and owns the tabs it opens, so several agents can
  share one browser without stepping on each other. You can pause a task and take a tab back at any time.
- **A real dev loop for userscripts.** `bctl script push` matches installed scripts by `@name` and `@namespace`, so
  each push updates the installed copy in place. `push-all` installs a whole folder, in one browser or all of them.
- **Firefox and Zen, not only Chromium.** Chrome, Arc, Ardia, Brave, Edge, Vivaldi, Firefox, Zen, and other forks are detected.
- **Built for agents.** Output is compact text by default and JSON on request, to keep token use low.
- **Local only.** The CLI talks to the extension over a Unix socket and Native Messaging. Nothing is sent to a server unless you turn on [anonymous usage counts](#anonymous-usage-counts), which are off by default.

This is command targeting and task ownership, not a sandbox. Cookies and site state are shared with your profile, so
only point agents you trust at it.

## Install

You need two parts: the extension and the local tools.

### 1. Extension

- **Firefox and Zen:** install [LBcat from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/lbcat/).
- **Chrome and other Chromium browsers:** install [LBcat from the Chrome Web Store](https://chromewebstore.google.com/detail/lbcat/kahoajflpencacfboacdkmhldlehmbpa). To run your own build
  instead, build it and load `dist/ext/chrome` as an unpacked extension:

  ```sh
  pnpm install
  pnpm run build
  ```

### 2. CLI, daemon, and native host

On macOS, or on Linux with [Homebrew](https://docs.brew.sh/Homebrew-on-Linux):

```sh
brew install latentbyte/tap/lbcat
browser-control install
```

The first command installs `browser-control` (also linked as `bctl`), `browser-control-daemon`, and `lbcat-shim`. The
second registers the Native Messaging host for every browser it finds. Restart the browser afterwards, then run
`browser-control doctor` to check each piece of the setup. Desktop notifications, including click-to-approve agent
window requests, work on macOS and Linux. On Linux they need `notify-send`, and clicks need version 0.7.9 or newer.

Chromium browsers trust the LBcat Chrome Web Store ID. For an unpacked build, pass its ID from `chrome://extensions`:
`browser-control install --extension-id <id>`.

To build from source on Linux or macOS, you need Go 1.25 or newer and [just](https://github.com/casey/just).
This puts the tools in `~/.local/bin` (add it to your `PATH`) and registers the Native Messaging host:

```sh
git clone https://github.com/latentbyte/lbcat
cd lbcat
just browser-control-install
brew install terminal-notifier       # macOS: desktop notifications
sudo apt install libnotify-bin       # Debian or Ubuntu: desktop notifications (notify-send)
```

## Allow user scripts

Browsers only let an extension run userscripts after you allow it. Until you do, the LBcat popup shows a warning and
scripts do not run. Chrome and Edge need version 120 or newer; on older versions, update the browser first.

### Allow User Scripts toggle

Chrome 138 or newer and Edge 144 or newer: open `chrome://extensions` (or `edge://extensions`), click **Details** on
LBcat, and turn on **Allow User Scripts**.

### Developer mode

Chrome 120 to 137 and Edge 120 to 143: open `chrome://extensions` (or `edge://extensions`) and turn on **Developer
mode** in the top corner of the page.

### Firefox

Click **Request Permission** in the LBcat popup and accept the prompt. You can also open `about:addons`, choose LBcat,
and turn on the userscripts permission on the **Permissions** tab.

## Quick start

```sh
bctl browsers                                    # connected browsers, e.g. zen-01
bctl --browser zen agent-window create           # the window agents may use
bctl --browser zen session begin --label "demo"  # prints a handle such as zen:ab12cd34
bctl --session zen:ab12cd34 tabs create https://example.com --active=false
bctl --session zen:ab12cd34 page content <tab-id>
bctl --session zen:ab12cd34 page screenshot <tab-id> --output /tmp/page.png
bctl --session zen:ab12cd34 session end --close-tabs
```

The full command reference is in [backend/browser-control/README.md](./backend/browser-control/README.md).

## Use it from an agent

Copy [backend/browser-control/skills/browser-control](./backend/browser-control/skills/browser-control) into your
agent's skills directory, for example `~/.claude/skills/browser-control`. The skill teaches the agent the session
workflow, the stopping conditions, and how to ask you for access.

Go programs can use the SDK in `backend/browser-control/pkg/browsercontrol`.

## Userscripts

Everything ScriptCat does still works: Tampermonkey-compatible scripts, background and scheduled scripts, cloud sync,
and the built-in editor. The API reference lives in the upstream
[ScriptCat documentation](https://docs.scriptcat.org/). Find scripts to install on
[Greasy Fork](https://greasyfork.org/scripts) and [OpenUserJS](https://openuserjs.org/). Questions and bug reports go
to [GitHub Issues](https://github.com/latentbyte/lbcat/issues).

To develop scripts on disk instead of in the built-in editor, point your build at a folder and watch it:

```sh
bctl script watch ~/my-scripts                # install each .user.js as soon as it changes
bctl script push dist/my-script.user.js       # one-off create or update
bctl script push-all ~/my-scripts --all-browsers
```

## Anonymous usage counts

Usage counts are off by default. If you turn them on, LBcat tells us, at most once a day, that it was used, and counts
each new script you install (extension) or each command you complete (`bctl`). It sends the product name, the
platform (`extension` or `cli`), the event name, and the version. The request carries no ids, and its body holds
nothing else: no account, device id, script, page content, or command arguments.

- **Extension:** Settings, Usage counts, "Share anonymous usage counts". On Firefox, turning it on asks for Firefox's
  optional data collection permission (technical and interaction data), which you can also change in `about:addons`.
- **CLI:** `bctl usage on` writes `usage_counts` to `~/.config/browser-control/config.json`; `bctl usage off` turns it
  off, and `bctl usage status` shows the state. If `DO_NOT_TRACK` or `CI` is set, the CLI never sends anything.

Each event is one request to `https://growth.lbyte.app/public/native-event-v1`. Nothing is queued while the setting is
off, and a failed send is dropped, not retried. Development and beta builds mark their events as test events, which are
never counted.

## Development

See [docs/DEVELOP.md](./docs/DEVELOP.md) and [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md). Common commands:

```sh
just check                  # tsc and eslint
just test                   # extension tests
just browser-control-test   # Go tests
```

## License and credits

The extension is licensed under [GPLv3](./LICENSE), the same as ScriptCat, which it is built on. Thanks to the
ScriptCat authors and contributors for the userscript engine.

The Go CLI, daemon, and SDK in `backend/browser-control/` are original work licensed under
[Apache-2.0](./backend/browser-control/LICENSE).

### Support LBcat

LBcat and the bctl tools are free, with no paid tier. If LBcat saves you time, you can
[support it](https://latentbyte.com/support-us?app=lbcat&utm_source=lbcat&utm_medium=github&utm_campaign=support) with a tip.
