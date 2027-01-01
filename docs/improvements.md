# Improvement rounds

Ranked findings from bounded review-and-improve rounds, newest first. Done items carry their commit; items below
the cutline carry a recommended action. Read this before a new round so it does not repeat work.

## 2027-01-01: a new user's first script, from link to running or a clear reason

Lens: first-script path on the built extension in headless Chrome with a throwaway profile and a local test server
(open options, install from a link, install by pasting a link, switch on/off, edit, update, remove). Each fix has a
test that failed first.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Pasting a link that failed to download said `getInstallPageUrl failed` instead of the HTTP status or `url is html` | `script.test.ts` cases for a 404 and an HTML login page | medium: user cannot tell why install failed | s | done b1364446 |
| 2 | Site icons and site links ignored the scheme a script matches: icons were always fetched over `https://` (none for an http-only site) and links always opened `http://`. Now a site matched by `http://` alone gets http for both; `*://` and mixed matches get https | `favicons.test.ts` cases for http only, `*://` and both orders of a mixed match | low-medium: missing icon or wrong scheme on the site link | s | done 9cc327da, b592e989 |
| 3 | Pasting a `scriptcat.org/script-show-page/...` link while its API was unreachable hid that reason: the error was swallowed and the page itself was downloaded as if it were a script. Now the site's own message is shown, else `HTTP <status>` or the network error | `MainLayout.test.ts` cases for a network error, a status without a message and a status with one | medium: wrong reason shown | s | done b63276c0, 3ec7a6bf |

Checked and left alone: the link redirect rules in `script.ts`. This round first reported that `.user.js` links with a
query string did not open the install page. That was wrong: the old rules, loaded in headless Chrome 159, open it with
the full address, query and fragment included, because Chrome keeps the part of the address a rule does not match. The
rewrite (bf9846c0, b81e7535) stopped links with a fragment from opening the install page and was undone. Check any
change to these rules in a real Chrome: a JavaScript `RegExp` test shows neither how Chrome builds the redirect nor its
2KB limit per rule, and one rule over that limit makes Chrome reject the whole set.

Also not changed: editing a script and cancelling a save conflict logs an unhandled `SAVE_CANCELED` rejection
to the console but the UI still works; the install page still says "parse script info failed" for a header with
missing lines (old cutline item 7); some user-facing strings are hardcoded Chinese or raw English. Firefox and Edge
were not run; the e2e walk covered desktop headless Chrome at 1440 px.

## 2026-12-28, second pass: the small items the round below left

Lens: a fixed list, no survey. Each was reproduced first; findings 1 to 3 were checked in a headless Chrome 158 with a
throwaway profile and a separate `bctl` daemon. No version bump. 1, 4 and the `tabs list` and `doctor` changes reach
users with the next release.

| # | Finding | Evidence | Status |
| --- | --- | --- | --- |
| 1 | "Invalid MetaData block" did not say what was missing (old item 6) | new `script.test.ts` cases failed first; the extension names the lines on push and in the editor; the install page still says "parse script info failed" | done d1a504ab |
| 2 | A failed `tabs list` printed its error twice (old item 7) | new `client_test.go` case failed first; the log line now appears only for a partial listing | done f35c08c3 |
| 3 | `doctor` passed with "Allow User Scripts" off (old item 8) | new `doctor_test.go` cases failed first; uses the existing `script.status`, no new permission | done a8089738 |
| 4 | The Script Sync row overflowed at 390 px (old item 9) | card content 334 px in 321 px before; fields now stack; at 1440 px the same row, about 8 px lower | done 0844a3be |
| 5 | The popup entry test timed out at random | 15 of 25 runs failed on a loaded machine: the test's own `import()` compiled the popup inside the 500 ms timeout; same fix in the options entry test | done 289fd47e |

Below the cutline:

6. A test run can fail with every test passing, when jsdom or a transition timer fires after the file's environment is
   gone (seen once from `ScriptTable.test.tsx`, once from `ConnectionStatusDot.test.tsx`). Recommended: unmount after
   each test in `tests/vitest.setup.ts`, in its own change.
7. The install page reports a header with missing lines as "parse script info failed" (`src/pages/install/utils.ts`).
   Recommended: show the same message there.

## 2026-12-28: silent update failures, `doctor`, mistyped commands, narrow options page

Lens: first use, script updates and `bctl` errors, on a headless Chromium with a throwaway profile at 390 and 1440 px
and a separate `bctl` daemon. Each fix was reproduced first and has a service, component or Go test that failed before it; the batch update page
itself has no tests (checked in the browser). The review added: a failed silent update and an Update click after the
background restarted were also silent, and `bctl <group> help` had stopped working; all fixed. Firefox was not run.
No version bump in this round: it was held for the release already in progress.

| # | Finding | Evidence | Impact | Effort | Risk | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | An offered update that could not be downloaded did nothing: no page on a single check, a silent failure for Update and Update All, a dead title click | `script.ts` `openUpdatePage` swallowed the error; batch update installed an empty entry | high | s | low | done 4dfeae20 |
| 2 | A batch check left scripts it could not check out of the report, so the rest read as complete | script with a 404 update address was absent from "1 updates required" | high | m | low | done 4e15e009, 2a77a7cb |
| 3 | `bctl doctor` on a new install said the extension version was unknown and to update both sides | the version came from `agentWindow.status`, which fails without an agent window | medium | s | low: falls back for older LBcat | done 31004881 |
| 4 | A mistyped subcommand (`bctl script pusj`) printed help and exited 0 | scripts read the typo as success | medium | s | low: a bare group still prints help | done 14b86d65 |
| 5 | The options sidebar took 170 of 390 px and clipped the content | screenshots at 390 px | medium | s | low: a saved choice wins | done 93871e85 |

Below the cutline (numbering continues from the table):

6. `script push` of a header with only `@name` fails with "Invalid MetaData block" and no reason. Recommended: name the missing lines. Done in the second pass above.
7. `tabs list` without an agent window prints the error twice, once as a timestamped log line. Recommended: drop the log line. Done in the second pass above.
8. `bctl doctor` does not check "Allow User Scripts", although `script status` reports it. Recommended: add the check. Done in the second pass above.
9. With the sidebar collapsed, the Script Sync row in Settings is still cramped at 390 px. Recommended: stack its fields in the next mobile pass. Done in the second pass above.
10. A script whose update address can never be fetched is listed as unchecked after every batch check. Recommended: leave it; it has no update path.

## 2026-12-26: a new user's first script install

Lens: walk from a script link to seeing the script run, in a fresh headless Chromium profile at 390 and 1440 px, with
"Allow User Scripts" off (the browser default) and on. Findings 1 to 3 were reproduced twice first. Finding 5 was checked
after the fix in headless Firefox 162: install, request the permission, script runs. Edge was not run.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | The install page sent two installs for each new script | new `install/App.test.tsx` case failed first; one install message per click now | high | s | done f6464bb2 |
| 2 | With "Allow User Scripts" off, the page said "Install Successful" and closed, and the script never ran | new case failed first; the page now stays open and says how to enable it, also when a page script is installed again or a subscription is added | high | s | done ce0f6c6a |
| 3 | "Author: undefined" when a script names no author | new case failed first; the line is hidden | low | s | done 6274054e |
| 4 | "exeuction" typo in the exclude menu item | by reading | low | s | done 16393699 |
| 5 | Firefox users without the userscripts permission were told to enable developer mode | new case failed first; the guide now names "Request Permission", the install page has the button, and the page stays open after the grant (new `runtime.test.ts` cases, and the Firefox walk) | high | s | done in 4.35.142 |

Version bump 4.35.142.

Below the cutline (numbering continues from the table):

6. The install page lists `@match` rules under "Script runs in" but not `@include` rules, so a script with only `@include` shows nowhere it runs. Recommended: list both.
7. A script link clicked within about 0.2 seconds of browser start opens as plain text, before the redirect rules are registered. Recommended: leave it.
8. The import page shows an empty "Author: " line, and `import_local_success` reads "Suceeded". Recommended: fix both together.
9. At 390 px the options sidebar takes too much width and the red safety warning on the install page breaks mid-word. Recommended: fix with the next mobile pass. Sidebar done 93871e85; the warning is still open.
10. `e2e/install.spec.ts` installs from a public URL that now returns 404. Recommended: serve the script locally.
11. On browsers the guide cannot name (WebKit-based ones), it says "UNKNOWN". By reading. Recommended: leave it until such a browser is supported.
12. A fast double-click on Install still installs twice, because the page only locks after the first install returns. Recommended: lock on click.
13. Watching a local script file installs it without the blocked-scripts guide. By reading. Recommended: check there too.
14. A subscription with only background scripts also shows the guide, because its script types are unknown at that point. Recommended: leave it.

## 2026-12-24: filed `bctl` bugs from the install audit

Lens: the four bugs reproduced and filed in the round below. Each got a failing test first, then a run with the built
extension and Go binaries in a separate headless Chromium 158. Firefox-based browsers were not run.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | `page goto` and `tabs create` reported success for an address without a scheme and for an unreachable site | new `tab-navigation.test.ts` and `native-messaging.test.ts` cases failed first; the first is now `INVALID_ARGUMENT`, the second `LOAD_FAILED` with the browser's error, also for clicks and history | high: agents act on the wrong page | m | done 25bbfae0 |
| 2 | `page goto` returned the old page when the server took more than about 1 second to answer | 8 new cases failed first; Chromium sends no tab event before the answer, so the wait now follows `webNavigation` | high | m | done 87becb9f, 510e1188, 365cdc7c |
| 3 | `script push-all` failed every script after one over 1 MB | new Go tests failed first; a request refused before anything is written keeps the connection | medium | s | done f97d8222 |
| 4 | `script watch` went silent after its folder was deleted and created again | new Go test failed first and passes on macOS and Linux | medium | s | done 29fb6335, 2611dd1a |

Version bump 4.35.140.

Below the cutline (numbering continues from the table):

5. The in-extension agent tools take an address without a scheme too (`core/tools/tab_tools.ts` `open_tab`, `service_worker/dom.ts` `navigate`). By reading. Recommended: refuse it the same way.
6. `script watch` does not notice when a parent folder is renamed, or a symlink on the way is pointed elsewhere; it keeps following the original folder. By reading. Recommended: leave it until someone needs it.
7. `script push --reload-tabs` cannot reload any tab: `internal/cli/isolation.go` does not send the task session with `script.push`, so the task's own tabs are skipped ("none matched") and other tabs are refused with `SESSION_REQUIRED` after the script is installed. Reproduced in Chromium 158; older than this round. Fixed in 4.35.141: the session goes with the push when `--reload-tabs` is set.

## 2026-12-23: install audit on Linux, then the fixes

Lens: use the product as its docs tell a new user to, on Linux, and fix what breaks. Each fix was reproduced first.
Findings 1 and 3 were checked in real browsers; finding 2 only against a simulated Homebrew folder layout.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | On Linux `browser-control install` did not find new Firefox, Zen, Floorp and LibreWolf profiles under `~/.config`, and wrote the Zen and Floorp host files where they are never read | Firefox 162, Zen 1.28b, Floorp 12.21.6, LibreWolf 162.0.1 and Waterfox run with one location at a time; new `install_test.go` cases failed first | high: never connects | s | done 8c79a5c9 |
| 2 | A Homebrew upgrade on Linux broke the browser connection, because the host file named the old version folder | new `install_test.go` and `doctor_test.go` cases failed first; `install` and `doctor` also repair existing files | high | s | done 47c697d8 |
| 3 | Backup and restore lost a script's own page rules, run-at, update settings and all subscriptions | 6 of 8 new `restore.test.tsx` cases failed first; older backup files still restore | high: silent data loss | m | done 0cc68142, 2fd87a03, a2b1604f |

Version bump 4.35.139.

Below the cutline (numbering continues from the table; items 4-6 and 10 were reproduced):

4. `browser-control script push-all` fails every script after one over 1 MB, because the refused request closes the shared connection. Fixed 2026-12-24, item 3 above.
5. `page goto` and `tabs create` report success for an address without `https://` and for an unreachable site. Fixed 2026-12-24, item 1 above.
6. `script watch` goes silent after its folder is deleted and created again. Fixed 2026-12-24, item 4 above.
7. Cloud sync (not cloud backup) does not carry a script's own page rules between devices. By reading. Recommended: decide which settings should follow the user first.
8. `push-all --parallel` ignores `--browser` and pushes to every connected browser. By reading. Recommended: honor the selection.
9. Flatpak and Snap builds of the browsers were not checked, so finding 1 may remain for them. Recommended: test one of each.
10. `page goto` reports success with the old page when the server takes more than about 1 second to answer. Fixed 2026-12-24, item 2 above.

## 2026-12-23: bug round over scripts, sync, backups and the options page

Lens: reproducible user-visible bugs in installing, updating and running scripts, then the options page, sync, backup
and restore, the copy picker and `bctl`. Starting state measured first: `just check` passed with 0 errors (27 warnings),
`just test` passed (2778 tests), `just bctl-check` and `just bctl-test` were green.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Changing a script's run-at and re-registering it dropped the override | upstream afe97d81; new runtime cases failed first | medium | s | done 0b3859b5 |
| 2 | A script with a rule for a browser-internal address (`@exclude chrome://*`) never registered, so it ran nowhere | upstream 80854540; Chromium rejects the pattern with "Invalid scheme"; rules cached by earlier versions are rebuilt | high | s | done 2e5d25bf, dcb0dadf |
| 3 | Restoring a backup dropped `@require` and `@resource` contents, so scripts whose dependency is offline stayed broken; scripts sharing a dependency also lost each other's claim on it | upstream 9455976f and 7b9c3a42; the link race was found in review and reproduced | high | s | done 7612f18f, 9414627e, 7be104fd |
| 4 | Backup import could attach a dependency to the wrong file | new `backup.test.ts` cases failed first; also present upstream | high | s | done d9b739ca |
| 5 | Same-named scripts and dependencies overwrote each other inside a backup | new `backup.test.ts` cases failed first; also present upstream | high: silent data loss | s | done d7ab694a |
| 6 | One unreadable dependency made the whole backup export fail | upstream 89bdb641 | high | s | done 9f9f3c6e |
| 7 | A failed update check said "latest version", and failure messages read "undefined" | upstream 919ea1ff; the message layer throws plain strings | medium | s | done 69b47872, 38d4be0b |
| 8 | One failed download stopped the remaining silent updates | new `script.test.ts` case failed first | medium | s | done ce1dcb1d |
| 9 | A script that lost its last page rule kept running on the old pages | 2 new runtime cases failed first | medium | s | done 000d9b96 |
| 10 | Removing a script's own exclude, tag or early-start in its settings did not stick | upstream 550c0b17; 3 new cases failed first | medium | s | done 82a2f462 |
| 11 | The path of an S3 endpoint was dropped, so services such as Supabase could not sync | upstream 44095fee; endpoints that already end with the bucket still work | medium | s | done 03ce650a, d8320ef5, 8d2806e0 |
| 12 | Old logs were never cleaned up on the configured schedule | new `log-cleanup.test.ts` case failed first | low | s | done 8ebbe41e |
| 13 | The copy picker kept tabs checked that were not among the selected web tabs | new `tab-share.test.ts` case failed first | medium | s | done 2ae63ff9 |
| 14 | `GM_xmlhttpRequest` lost response headers when the reply had no content type | upstream a1bc6b7b | medium | s | done 87a486af |
| 15 | `GM_download` with an empty URL never reported an error | upstream 125d58b5 | low | s | done 6c8bc29b |
| 16 | A failed cloud transfer was recorded as synced, so the change was never sent or fetched | 5 new cases failed first; a restored older version, or a restored deleted script, is also uploaded rather than replaced or removed | high: silent data loss | s | done 9a748ae3, ea222e29, d4cc7bf8, 969dd8b2 |
| 17 | `bctl` saved every script with a non-Latin name as `unnamed.user.js`, overwriting the previous one | new Go test failed first | high for those names | s | done bc1a2809 |
| 18 | `bctl script push-all --parallel` failed without a reason | new Go test failed first | low-medium | s | done 36009005 |
| 19 | Pushing a script with `bctl` replaced its source and update address, which stopped updates | 7 new cases failed first | high | s | done d23b42c5 |
| 20 | The import page reported success for scripts that failed, and could not retry them | new `import/App.test.tsx` cases failed first | medium | s | done a5695a84, d71e48f1, 1e8784b2 |
| 21 | An install address with a stray percent sign or non-UTF-8 escape blanked the options page | 4 new cases failed first with "URI malformed" | high | s | done 565afd6e, 19153b7b |
| 22 | Toggling a subscription in a sorted or filtered list changed another row's switch | new `SubscribeList.test.tsx` case failed first | medium | s | done 19153b7b |
| 23 | Every successful cloud restore also showed "Import Error undefined"; a failed local export left its button loading | 3 new `Tools.test.tsx` cases failed first | medium | s | done 7cf12769 |
| 24 | Batch export failures showed nothing, and the batch update check could finish without a message | 2 new `ScriptTable.test.tsx` cases failed first | low-medium | s | done ebfb631e |
| 35 | Turning a script on or off before a newer cloud version was pulled uploaded the old code over it | 30 of 48 new `synchronize.conflict.test.ts` cases failed first; sync now compares code with the last synced copy, and keeps both versions when both changed | high: silent data loss | m | done 1dffaafd, ddb674df, e9069288, f6d21c31, af92f35f, f7796a40, 1bdcc4ce, cd161c4f |
| 37 | Batch updates and automatic silent updates installed new versions that reach sites the domain rules block | 3 new `script.test.ts` cases failed first; such scripts stay listed with a tag, and Update on that script opens the install page | medium | s | done 63f83901 |
| 38 | Importing a backup replaced a different script that shared its name and namespace | 3 of 4 new import cases failed first; the backup's own ID is matched first | medium: data loss | s | done fcbe1dd4, 773fcb90 |
| 39 | A sync conflict had no screen, so it lasted until the code was made the same by hand | Settings lists conflicts with a comparison and a choice; if either copy changed since it was shown, nothing is replaced | medium | m | done 24597b28, 24336bf9 |

Version bump 4.35.137.

Checked and not findings: clearing every page rule in the script settings falls back to the script's own rules on purpose.

Below the cutline (numbering continues from the table, items 25, 27-34 and 36):

25. **Permission-adjacent, not fixed here:** upstream afe97d81 also changes a permission check in `gm_api.ts`. Recommended: review that part on its own.
27. `deleteCloudScript` swallows a failed delete, so the script comes back at the next sync. By reading. Recommended: remember pending deletes the way pending uploads are remembered now.
28. A menu shortcut (`accessKey`) also fires while typing in a text field in the popup, because the listener does not check the target. By reading. Recommended: ignore key presses from input fields.
29. A subscription script that fails to download is not retried until the subscription's version changes. By reading. Recommended: retry at the next check.
30. `bctl` saved copies of scripts with the same name but different namespaces still share one file. Recommended: add the namespace when two names collide.
31. `bctl script get` always prints the source, so `--source` changes nothing. Recommended: print metadata by default, or drop the flag.
32. The `cleanupTempStorage` alarm is recreated at every service worker start, which resets its 30-minute countdown. By reading. Recommended: create it only when missing.
33. Upstream changes not taken: 3cb56004, 3f540486 and fc9ae99b (large sync rewrites), 95e64a8e and 4e02a3e4 (`GM_xmlhttpRequest` cookies), 3a584125 (Firefox http requests blocked by CSP). Recommended: merge upstream as its own task.
34. Deleting a script while one of its dependencies is still downloading leaves that dependency stored for good, because the finished download links it to the deleted script. Reproduced in review; older behavior. Recommended: check that the script still exists before linking.
36. Sync limits left after item 35. A machine still on an older version can overwrite newer cloud code, so update every machine. With no sync record (first sync, or after signing in to the drive again or changing the WebDAV address, username or access token), a newer cloud file still wins by time, and a script that differs but is not newer in the cloud stops as a conflict. Switching accounts in the middle of a sync, or on an older LBcat version, is not detected. An edit made while sync was off is uploaded only at the next save. A delete on another device still removes an unsynced edit here, with a notification, unless the script is already listed as a conflict; then the user chooses. Deleting a conflicting script here removes only this copy, and the cloud copy returns at the next sync. If another device uploads in the moments between this browser's upload and its next look at the folder, that version is recorded as already seen. Pulling code refreshes the local time, so it can beat an on/off choice another device made earlier but had not synced. A conflict lasts until the user picks a copy in Settings or the code matches; this includes two devices auto-updating to different versions. If another device uploads between the last check and the write of the chosen copy, that upload is replaced. Recommended: decide on each one separately.

## 2026-12-15: fourth improve round over the in-extension agent tools

Lens: bugs and broken functionality in the agent tools and the agent `open_tab` navigation wait. Starting state
measured first: `just check` passed with 0 errors (27 warnings), `just test` passed (2669 tests), and
`just bctl-check` / `just bctl-test` were green.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Agent `open_tab` registered its `tabs.onUpdated` listener after `chrome.tabs.update`, so a fast navigation could finish before the listener existed and the tool waited the full 30s fallback before returning | the new `tab_tools.test.ts` case failed first (`onUpdated` call order 77, `update` 76); the listener is now installed before the navigation starts and cleaned up if `update` rejects | medium: navigating an existing tab stalls for 30s on fast pages | s | done 8b417831 |
| 2 | `web_fetch` and `get_tab_content` fed `max_length` straight to `String.prototype.slice`: a negative value dropped that many characters from the end, and a value below 1 returned empty content with `truncated: true` | four new cases failed first (`max_length: -5` returned 195 characters, `0.5` returned `""`); non-positive, non-finite limits now mean no limit and positive limits are floored | low-medium: silently wrong page/file content for a malformed limit | s | done 1aee71dd |
| 3 | `web_search` passed `max_results` straight to `slice` and to the engines: `-1` returned every result except the last, and `2.9` sent `num=2.9` to Google | two new cases failed first (negative returned 9 of 10, Google URL ended `num=2.9`); the value is now floored and clamped to 1-10 | low-medium: wrong result count and invalid engine parameters | s | done 319d3160 |
| 4 | `opfs_read` passed `offset`/`limit` straight to `slice`: `limit: -1` returned all but the last line, and fractional values reported a fractional `startLine`/`endLine` and selected an extra line | two new cases failed first (`limit: -1` returned content instead of an error; `offset: 2.9, limit: 2.9` returned three lines); finite values are floored and `limit <= 0` is rejected | low-medium: reading the wrong part of a workspace file | s | done 462ae3d4 |
| 5 | `update_task` accepted any truthy `status` and persisted it, so a model using `done` produced a task the UI rendered as pending forever | new `task_tools.test.ts` case failed first with the persisted status `done`; only `pending`, `in_progress`, and `completed` are accepted now | low: a stuck-looking task list after a mistyped status | s | done ab12e9f1 |

Version bump 4.35.120 (10706172).

Checked and not findings: `web_fetch` and `get_tab_content` were the only `max_length` callers; `list_tabs` builds its
regexes without the `g` flag, so `lastIndex` cannot go stale; `parseRegion` checks its slice length before indexing;
`page.wait`/`waitForTabUrl` still compile their regexes inside a guarded `new RegExp`; the `open_tab` timeout also
removes its listener and timer when the update call rejects.

Below the cutline (numbering continues from the table, items 6-8):

6. `opfs_read` accepts any `mode` string: `text` and `auto` are checked, everything else falls through to blob mode, so a typo such as `md` returns a blob URL instead of text or an error. Recommended: validate the enum and return `INVALID_ARGUMENT`.
7. `page.content` does not validate `--format`: the extension maps anything other than `html`/`markdown` to `text`, so `--format makrdown` silently returns plain text. Recommended: reject unknown formats in the CLI and extension.
8. `bctl page screenshot --quality` accepts values outside 0-100 and passes them to the browser, while `--max-pixels` treats any non-positive value as "disabled" without saying so. Recommended: validate the documented ranges when the screenshot command is next touched.

## 2026-12-14: third improve round over the pre-push scan gate and the popup site search

Lens: bugs and broken functionality. Starting state measured first: `just check` passed with 0 errors (27 warnings),
`just bctl-check` and `just bctl-test` were green, `just test` had 2 failures in `scripts/secrets-pushed.test.ts`.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | `scripts/secrets-pushed.test.ts` decided whether to run with `command -v gitleaks`, which passes for a shim that cannot run (a mise shim with no version set, a broken symlink), so both scan cases failed even though the hook itself fails closed correctly | baseline `just test`: the clean-push case exited 1 and the leak case printed mise's `No version is set for shim: gitleaks` instead of `leaks found`; the gate now runs `gitleaks version`, verified both ways (broken shim: file skips; the installed 8.30.1 binary on `PATH`: 5/5 pass) | medium: the repo's main test target was red on this class of host | s | done e195db76 |
| 2 | The popup's "find scripts for this site" link kept the trailing dot of a fully-qualified URL (`https://www.example.co.uk./`), so the `-2` label cut produced `by-site/uk.` (same class as the 2026-12-12 item 2 and 2026-12-13 item 7 misses) | node probe of `new URL("https://example.co.uk./")` and the `siteHost` cut, then a new failing case in `script-search.test.ts`; hosts are now stripped of trailing dots like the browser does before picking the site, which also fixes the OpenUserJS query string | low: wrong-site script search on FQDN-form URLs | s | done 9a8a32d2 |
| 3 | `bctl page click --at` accepted `NaN`, `Inf` and `-Inf`: `strconv.ParseFloat` returns them without an error, so the command passed its own validation and failed later (at the daemon connect step with no daemon, at `json: unsupported value` once the request is marshalled) | two new cases in the `TestPageActionArgumentErrors` table failed first with the daemon-connect error instead of `--at must be x,y`; `parsePoint` now rejects non-finite values with the same message | low-medium: a documented coordinate flag fails with an unrelated error and no hint | s | done cd9222be |

Version bumps 4.35.118 (9ba98586) and 4.35.119 (b047dbc7).

Checked and not findings: `page.wait --url` already wraps `new RegExp` and reports `INVALID_ARGUMENT`; `bctl script toggle` sends no
`enabled`, so the extension's `Boolean(args["enabled"])` coercion is never fed a string; `bctl` docs (README note, skill, SMOKE-TEST)
name the same `browser-control.log` path `paths.go` writes; `sort()` calls in `ScriptList/hooks.tsx` only order string keys.

Below the cutline (numbering continues from the table, items 4-7):

4. **Security-adjacent, not fixed here:** the batch-update flow (`ScriptService.batchUpdate` around `script.ts:1169`) has its own `slienceUpdates` loop that fetches new code and calls `installScript` with `upsertBy: "system"` without the `updatedHostsAllowed` check the 2026-12-13 fix added to `openUpdateOrInstallPage`, so a batch update can still move a script onto a host the domain rules block without a prompt. The extension's `page.fetch` fix (2026-12-07 item 1) and the silent-update fix show the same defect class. Recommended: pass every silent install through one helper that runs `updatedHostsAllowed`; needs the owner's go because it changes the domain-rule enforcement surface. Done in 63f83901 (2026-12-23 item 37).
5. `page-content.ts` appends its truncation notice after slicing, so `--max-chars 100` returns a little over 100 characters and callers doing exact budgeting see an overshoot. Recommended: reserve the notice length inside the budget if a caller complains.
6. `tabs get`, `guide`, and other Go commands print through `fmt.Println` instead of `cmd.OutOrStdout()`, so new tests cannot capture them. Recommended: switch opportunistically when touching those files.
7. The popup suffix handling is still two hand-rolled lists (carried over from item 9 of 2026-12-13). Recommended: leave until users report other suffixes.
8. Not a bug check but a standing gate: `scripts/secrets-pushed.test.ts` still skips on hosts whose gitleaks shim cannot run, so the real scan runs only on hosts where the tool works. Recommended: make `doctor`-style toolchain checks part of CI if secret scanning must gate pushes there.

## 2026-12-13: second improve round over daemon lifecycle, tab navigation and test temp dirs

Lens: bugs and broken functionality. Every fix reproduced first: Go test failures on a full `/tmp`, new
`tab-navigation.test.ts` cases timing out, stale/non-positive PID file contents run against the built binary, and
a live `--background` start showing no log file and the shell's process group.

| # | Finding | Evidence | Impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Go tests hardcoded `/tmp` in 12 `os.MkdirTemp` calls, so they failed with disk-quota errors exactly on shared/full-`/tmp` hosts even with `TMPDIR` set | `just bctl-test` failures naming `/tmp/bc-approval-*` while `TMPDIR=/var/tmp/...`; `t.TempDir()` was tried first and broke unix-socket paths over 108 chars, so the fix is `os.MkdirTemp("", ...)` (keeps the short random path, respects `TMPDIR`); a follow-up after review found that respecting a *long* `TMPDIR` breaks the opposite way — unix socket paths cap at ~107 bytes, so socket-binding test helpers now pick a short temp base (home, then `/tmp`) when TMPDIR plus the socket suffix would exceed the limit, and the approval socket file itself was shortened to `ask-<id>.sock` | medium: the Go suite cannot run on this class of host | s | done 53b2ece0 |
| 2 | `navigateTab` on a tab already loading missed the load: no `loading` event was ever seen, so `completed` never resolved and the wait ended in `LOAD_TIMEOUT` (or reported no navigation) after the page finished | new `tab-navigation.test.ts` cases (url-only events, complete-only) timed out before the fix; the watch now seeds its loading flag from the tab's initial status before the trigger | medium: agent goto/click waits fail on slow pages that were already loading | s | done 646962f5 |
| 3 | `daemon stop` on a stale PID file said `sending SIGTERM to <pid>: no such process` and left the file; whitespace/newlines around the pid parsed as invalid | built-binary runs and new `daemon_stop_test.go` cases before the fix; now probes with signal 0, removes the stale file and says so, trims whitespace | low-medium: the one command users run when things look stuck misleads them | s | done 50197974 |
| 4 | A PID file containing `0` or a negative number was fed to `FindProcess`/`Signal` and answered with `process not initialized`, where `kill(-1)` semantics make non-positive pids special | built-binary run with pid files `0`/`-1`; Go's runtime blocks the broadcast, but the pid is still rejected now before any signal | low: misleading error, defense-in-depth | s | done 597293be |
| 5 | `daemon start --background` forked into the caller's process group with stdout/stderr discarded: closing the terminal took the daemon along, and a crash on start left no log even though `doctor` sends users to the state dir for logs | live run before the fix: daemon pgid equalled the shell's and no log file existed; now `Setsid` plus stdout/stderr redirected to `browser-control.log` (verified live: pgid equals pid, startup lines in the log) | medium: background mode unreliable on exactly the headless/SSH hosts it is for | s | done 4b83c5ae |
| 6 | `daemon status --json` down-shape carries `data.running:false`/`data.state` but the running shape had neither, so a script branching on `data.running` read a live daemon as down | manual `--json` runs against a live daemon; the running shape now gets `running:true`/`state:"running"` added, other fields untouched | low-medium: breaks the health-check contract round 1 established | s | done b2ebc646 |
| 7 | Popup site search mapped `foo.github.io` to `github.io` (same class as round 1 item 2, via the public-suffix private section) | new `script-search.test.ts` case failed before the fix; `github.io`/`gitlab.io` now keep three labels | low: wrong-site script search on those hosts | s | done ff9b08b2 |
| 8 | `daemon stop` signalled whatever pid the PID file named, so a reused pid would take the SIGTERM meant for the daemon | new `daemon_stop_test.go` case: the old code SIGTERMed an innocent `sleep`; on Linux the stop path now compares the resolved `/proc/<pid>/exe` with the resolved CLI executable (or a sibling `browser-control-daemon`) and refuses on mismatch, unreadable `/proc` keeps the old behavior; non-Linux unchanged (an earlier name/cmdline-substring version was replaced after review: it refused renamed binaries and accepted unrelated processes merely mentioning `browser-control`) | low: rare, but the failure is killing an unrelated process | s | done c0ec2f9b |

Docs for the CLI changes: README note 8c790842, browser-control skill note a07f2854, version bump 4.35.116 (17b42f76).

Checked and not findings: `startKeepAlive`'s unhandled-rejection worry from 2026-12-12 item 5 does not occur
(`Repo.update` resolves `false` when the record is gone, storage errors never reject); `ping`/`browsers --json`
with no daemon keep the normal stderr-error-plus-exit-1 contract (only `daemon status` is the health-check
contract); `waitForTabUrl` regexes are built from a string with no flags, so `lastIndex` cannot go stale.

Below the cutline (numbering continues from the table, items 9-10):

9. The popup suffix handling is still two hand-rolled lists (second-level and the new private suffixes); unlisted suffixes (e.g. other private PSL entries) still collapse to the suffix. Recommended: only worth a vendored public-suffix snapshot if users report wrong-site searches beyond `github.io`/`gitlab.io`.
10. `navigateTab`'s seed is read before the trigger, so a `complete` arriving inside that one `tabs.get` round-trip can still be missed. Recommended: leave it; the window is one round-trip and the previous behavior was strictly worse.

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
