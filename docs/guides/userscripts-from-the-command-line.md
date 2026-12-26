# Manage userscripts from the command line, or let a coding agent do it

Keep your userscripts as files, edit them in your own editor, and have each save installed in the browser. This guide
uses LBcat, a free and open source userscript manager for Firefox and Chromium browsers, and `bctl`, its command line
tool. It runs on macOS. Linux builds exist but are not tested on a desktop yet, and there is no Windows version.

![The bctl script watch command installs a userscript, and the script runs on the page next to it](../reviews/chrome-store-shots/lbcat-shot-4-tab-cli-script-push.png)

## Set up

1. Install the extension from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/lbcat/) or the
   [Chrome Web Store](https://chromewebstore.google.com/detail/lbcat/kahoajflpencacfboacdkmhldlehmbpa).
2. Install the command line tool, then restart the browser:

   ```sh
   brew install latentbyte/tap/lbcat
   browser-control install
   ```

3. [Allow user scripts](../../README.md#allow-user-scripts) for LBcat. Browsers keep this off until you turn it on.
4. Check that scripts can run:

   ```sh
   bctl script status
   ```

   The first line should say `runner: userScripts API`. If it says `userScripts API unavailable`, the browser still
   blocks userscripts: go back to step 3.

With more than one browser connected, name the one you mean, for example `bctl --browser firefox script status`. This
applies to every command below except `push-all --all-browsers`.

## Install a script from a file

Save this as `~/my-scripts/hello.user.js`:

```js
// ==UserScript==
// @name         Hello
// @namespace    demo
// @version      1.0
// @match        https://example.com/*
// @grant        none
// ==/UserScript==

document.title = "Hello from a file";
```

Then push it and open <https://example.com>:

```sh
bctl script push ~/my-scripts/hello.user.js
```

```text
hello.user.js -> created (uuid: b27589a4-4568-4921-8df2-ad417b9b901f)
```

There is no install dialog. Pushing the same file again updates the installed copy, because LBcat matches scripts by
`@name` and `@namespace`.

## Install on every save

```sh
bctl script watch ~/my-scripts
```

Edit any `.user.js` file in the folder, save, and reload the page. A few details that save time:

- You don't need to raise `@version` for a change to be picked up.
- Changes to the header count too. Edit `@match` and the script moves to the new site.
- A new file in the folder is installed as a new script.
- No browser tab has to stay open for the watch to work.

If you write TypeScript, point your build at the folder. Any tool that outputs a `.user.js` file works. If your
build deletes and recreates the folder, restart the watch afterwards.

## List, turn off, and remove scripts

```sh
bctl script list                       # id, on or off, name, version
bctl script get <uuid>                 # header and source
bctl script toggle <uuid>              # turn on or off
bctl script delete <uuid> --confirm
bctl script push-all ~/my-scripts --all-browsers
```

The last command installs a whole folder in every connected browser, for example Firefox and Chrome together. Add
`--json` to `list` when a script reads the output.

## Let a coding agent do it

Claude Code, Codex, and other agents that can run shell commands can use the same commands. There is no server to add
to the agent's settings. Ask for something like:

> Write a userscript that hides the sidebar on example.com. Save it in ~/my-scripts and install it with
> `bctl script push`.

The agent can also check its work. In a separate browser window that you hand it, it can open the page, read it, and
take a screenshot. To teach an agent those steps, copy the
[browser-control skill](../../backend/browser-control/skills/browser-control) into its skills folder.

Script commands are not limited to that window: an agent that can run `bctl` can change any script in LBcat. Your logins
are shared too. Use it only with agents you trust.

## How this compares with Tampermonkey and Violentmonkey

Checked on December 26, 2026. All three can work with an external editor and with coding agents, in different ways.

| | LBcat | Tampermonkey | Violentmonkey |
| --- | --- | --- | --- |
| Edit in your own editor | `bctl script watch` on a folder | A stub script that loads a local file with `@require` in Chromium browsers, TamperDAV, or vscode.dev through a second extension ([FAQ](https://www.tampermonkey.net/faq.php?locale=en&q=Q402)) | "Track external edits", while the install tab stays open ([guide](https://violentmonkey.github.io/posts/how-to-edit-scripts-with-your-favorite-editor/)) |
| Coding agents | Shell commands | MCP server plus the Tampermonkey Editors extension ([repo](https://github.com/Tampermonkey/tampermonkey-mcp)) | MCP server, Node.js 24 or newer; can also inspect tabs you grant ([guide](https://violentmonkey.github.io/guide/ai-agent-access/)) |
| Needs a program on your computer | Yes, for `bctl` | For the MCP server and TamperDAV | For the MCP server, or if you track a file through a local web server |

Pick LBcat if your scripts live in a folder or a Git repo, or if you want the agent to open, click through, and
screenshot the page with the same tool that installs the script. If you only install scripts from sites like Greasy Fork, or you use Windows with an agent, Tampermonkey and
Violentmonkey are the safer choice: both have been around far longer.

LBcat is built on [ScriptCat](https://github.com/scriptscat/scriptcat) and runs Tampermonkey-compatible scripts. To move
over, export your scripts from the old manager as a zip file and load it in LBcat under Tools, Backup, Import File.
Check that they work, then turn them off in the old manager so they don't run twice.
