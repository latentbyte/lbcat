package cli

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

func missingWindowLatch(target string) string {
	sum := sha256.Sum256([]byte(target))
	return filepath.Join(filepath.Dir(protocol.SocketPath()), fmt.Sprintf("agent-window-missing-%x", sum[:8]))
}

func notifyMissingWindow(target string) {
	path := missingWindowLatch(target)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	latch, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return
	}
	_ = latch.Close()
	if err := runNotify("Agent browser blocked", "Open or designate the agent browser window with browser-control agent-window create or designate.",
		"--group", windowGroup(target)); err != nil {
		fmt.Fprintf(os.Stderr, "browser-control: agent-window notification failed (%v); agent browser remains blocked\n", err)
	}
}

// NotifyGuideStep tells the human an agent published a walkthrough step for them; clicking
// the notification focuses the guided tab
func NotifyGuideStep(started bool, title, summary, browserID string, tabID int) {
	if title == "" {
		title = "Agent walkthrough"
	}
	heading := "Agent guide: new step"
	if started {
		heading = "Agent guide started"
	}
	if err := runNotify(heading, title+": "+summary, focusTabOnClick(browserID, tabID)...); err != nil {
		fmt.Fprintf(os.Stderr, "browser-control: guide notification failed (%v)\n", err)
	}
}

// NotifyNeedsHuman tells the human an agent left a needs-human note; clicking the notification
// focuses the noted tab
func NotifyNeedsHuman(summary, browserID string, tabID int) {
	if err := runNotify("Agent needs you", summary, focusTabOnClick(browserID, tabID)...); err != nil {
		fmt.Fprintf(os.Stderr, "browser-control: note notification failed (%v)\n", err)
	}
}

// focusTabOnClick is the notify option that brings the tab and its window forward on click
func focusTabOnClick(browserID string, tabID int) []string {
	executable, err := os.Executable()
	if err != nil {
		return nil
	}
	return []string{"--on-click", shellJoin(executable, "--browser", browserID, "human", "tabs", "focus", strconv.Itoa(tabID))}
}

// shellJoin quotes each word for /bin/sh
func shellJoin(words ...string) string {
	quoted := make([]string, len(words))
	for i, word := range words {
		quoted[i] = "'" + strings.ReplaceAll(word, "'", `'\''`) + "'"
	}
	return strings.Join(quoted, " ")
}

// goos picks the notifier; tests switch it to cover both platforms
var goos = runtime.GOOS

// errNoClickAction means the notifier cannot run a command when the notification is clicked
var errNoClickAction = errors.New("this notify-send has no click actions (needs libnotify 0.7.9 or newer)")

// runNotify sends a desktop notification. options use notify.sh flags (--on-click <cmd>, --group <id>); without
// notify.sh they are translated for terminal-notifier on macOS or notify-send on Linux. Where clicks are not
// supported the notification is sent without its click action
func runNotify(title, body string, options ...string) error {
	return notify(title, body, options, false)
}

// runClickNotify is runNotify for a notification whose click is the point, as a click-to-approve request; it
// fails instead of sending one nobody can act on
func runClickNotify(title, body string, options ...string) error {
	return notify(title, body, options, true)
}

func notify(title, body string, options []string, requireClick bool) error {
	tool, args, detach, err := notifyCommand(title, body, options, requireClick)
	if err != nil {
		return err
	}
	if detach {
		// notify-send --wait blocks until the notification closes, so it runs in its own session and outlives
		// the CLI; the reaper goroutine only matters for a long-lived caller
		command := exec.Command(tool, args...)
		command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := command.Start(); err != nil {
			return fmt.Errorf("running notify-send: %w", err)
		}
		go func() { _ = command.Wait() }()
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := exec.CommandContext(ctx, tool, args...).Run(); err != nil {
		return fmt.Errorf("running %s: %w", filepath.Base(tool), err)
	}
	return nil
}

// notifySendClick runs notify-send with a default action and, when the human clicks it, the --on-click command;
// values travel as positional parameters so nothing is re-quoted
const notifySendClick = `choice=$("$1" --app-name=LBcat --wait --action=default=Open -- "$2" "$3") && [ "$choice" = default ] && exec /bin/sh -c "$4"`

func notifyCommand(title, body string, options []string, requireClick bool) (tool string, args []string, detach bool, err error) {
	if script, err := exec.LookPath("notify.sh"); err == nil {
		return script, append(options, title, body), false, nil
	}
	// browsers launch the shim with a minimal PATH, so also check the conventional install location
	if home, err := os.UserHomeDir(); err == nil {
		script := filepath.Join(home, "scripts", "compat", "notify.sh")
		if _, err := os.Stat(script); err == nil {
			return script, append(options, title, body), false, nil
		}
	}
	onClick, group := "", ""
	for i := 0; i+1 < len(options); i += 2 {
		switch options[i] {
		case "--on-click":
			onClick = options[i+1]
		case "--group":
			group = options[i+1]
		}
	}
	if goos == "linux" {
		notifier, err := exec.LookPath("notify-send")
		if err != nil {
			return "", nil, false, fmt.Errorf("no notifier found: install notify-send (libnotify, e.g. the libnotify-bin package)")
		}
		if onClick != "" {
			if notifySendActions(notifier) {
				return "/bin/sh", []string{"-c", notifySendClick, "sh", notifier, title, body, onClick}, true, nil
			}
			if requireClick {
				return "", nil, false, errNoClickAction
			}
		}
		return notifier, []string{"--app-name=LBcat", "--", title, body}, false, nil
	}
	notifier, err := exec.LookPath("terminal-notifier")
	if err != nil {
		return "", nil, false, fmt.Errorf("no notifier found: install terminal-notifier (brew install terminal-notifier)")
	}
	args = []string{"-title", title, "-message", body}
	if onClick != "" {
		args = append(args, "-execute", onClick)
	}
	if group != "" {
		args = append(args, "-group", group)
	}
	return notifier, args, false, nil
}

// clickNotifier names what a clickable notification needs on this platform
func clickNotifier() string {
	if goos == "linux" {
		return "notify-send from libnotify 0.7.9 or newer"
	}
	return "terminal-notifier"
}

// notifySendActions reports whether notify-send accepts --action, added in libnotify 0.7.9
func notifySendActions(notifier string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, notifier, "--help").Output()
	return err == nil && strings.Contains(string(out), "--action")
}

func clearMissingWindow(target string) { _ = os.Remove(missingWindowLatch(target)) }
