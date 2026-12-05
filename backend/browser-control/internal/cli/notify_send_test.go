package cli

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const notifySendWithActions = `#!/bin/sh
if [ "$1" = --help ]; then echo "  -A, --action=[NAME=]Text...   Specifies the actions to display to the user."; exit 0; fi
printf '%s\n' "$*" >> "$BC_TEST_NOTIFY_FILE"
case " $* " in *" --wait "*) [ -n "$BC_TEST_CLICK" ] && echo default ;; esac
exit 0
`

const notifySendWithoutActions = `#!/bin/sh
if [ "$1" = --help ]; then echo "  -u, --urgency=LEVEL"; exit 0; fi
printf '%s\n' "$*" >> "$BC_TEST_NOTIFY_FILE"
`

// stubNotifySend puts only a notify-send stub on PATH, hides ~/scripts/compat/notify.sh and switches to the
// Linux notifier
func stubNotifySend(t *testing.T, script string) (string, string) {
	t.Helper()
	state, err := os.MkdirTemp("/tmp", "bc-notify-send-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(state) })
	t.Setenv("XDG_STATE_HOME", state)
	t.Setenv("HOME", state)
	if err := os.MkdirAll(filepath.Join(state, "browser-control"), 0o700); err != nil {
		t.Fatal(err)
	}
	if script != "" {
		if err := os.WriteFile(filepath.Join(state, "notify-send"), []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	output := filepath.Join(state, "notifications")
	t.Setenv("PATH", state)
	t.Setenv("BC_TEST_NOTIFY_FILE", output)
	t.Setenv("BC_TEST_CLICK", "")
	previous := goos
	goos = "linux"
	t.Cleanup(func() { goos = previous })
	return state, output
}

func waitForFile(t *testing.T, path string) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(path); err == nil && len(data) > 0 {
			return string(data)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("%s was not written", filepath.Base(path))
	return ""
}

func TestLinuxNotifySend(t *testing.T) {
	t.Run("无点击动作时同步发送普通通知", func(t *testing.T) {
		_, output := stubNotifySend(t, notifySendWithActions)
		if err := runNotify("Agent needs you", "-check the form", "--group", "g1"); err != nil {
			t.Fatal(err)
		}
		data, _ := os.ReadFile(output)
		if string(data) != "--app-name=LBcat -- Agent needs you -check the form\n" {
			t.Fatalf("notify-send args = %q", data)
		}
	})

	t.Run("点击通知后运行 --on-click 命令", func(t *testing.T) {
		state, output := stubNotifySend(t, notifySendWithActions)
		t.Setenv("BC_TEST_CLICK", "1")
		clicked := filepath.Join(state, "clicked")
		if err := runNotify("Agent guide: new step", "Sign in", "--on-click", "printf 'focus 42' > '"+clicked+"'"); err != nil {
			t.Fatal(err)
		}
		if got := waitForFile(t, clicked); got != "focus 42" {
			t.Fatalf("click command output = %q", got)
		}
		data, _ := os.ReadFile(output)
		if string(data) != "--app-name=LBcat --wait --action=default=Open -- Agent guide: new step Sign in\n" {
			t.Fatalf("notify-send args = %q", data)
		}
	})

	t.Run("通知被关闭时不运行点击命令", func(t *testing.T) {
		state, output := stubNotifySend(t, notifySendWithActions)
		clicked := filepath.Join(state, "clicked")
		if err := runNotify("Agent needs you", "x", "--on-click", "touch '"+clicked+"'"); err != nil {
			t.Fatal(err)
		}
		waitForFile(t, output)
		time.Sleep(100 * time.Millisecond)
		if _, err := os.Stat(clicked); err == nil {
			t.Fatal("click command ran for a dismissed notification")
		}
	})

	t.Run("旧版 notify-send 发送不可点击的通知，审批请求直接报错", func(t *testing.T) {
		_, output := stubNotifySend(t, notifySendWithoutActions)
		if err := runNotify("Agent needs you", "x", "--on-click", "true"); err != nil {
			t.Fatal(err)
		}
		data, _ := os.ReadFile(output)
		if string(data) != "--app-name=LBcat -- Agent needs you x\n" {
			t.Fatalf("notify-send args = %q", data)
		}
		_ = os.Remove(output)
		if err := runClickNotify("Agent browser window", "Click to allow.", "--on-click", "true"); !errors.Is(err, errNoClickAction) {
			t.Fatalf("error = %v, want errNoClickAction", err)
		}
		if _, err := os.Stat(output); err == nil {
			t.Fatal("sent an approval nobody can click")
		}
	})

	t.Run("缺少 notify-send 时提示 libnotify 而非 terminal-notifier", func(t *testing.T) {
		stubNotifySend(t, "")
		err := runNotify("Agent needs you", "x")
		if err == nil || !strings.Contains(err.Error(), "notify-send") || strings.Contains(err.Error(), "terminal-notifier") {
			t.Fatalf("error = %v", err)
		}
	})

	t.Run("审批通知带点击动作，超时提示 notify-send", func(t *testing.T) {
		_, output := stubNotifySend(t, notifySendWithActions)
		err := AwaitWindowApproval("chrome-01", "Chrome", 300*time.Millisecond)
		var commandError *CommandError
		if !errors.As(err, &commandError) || commandError.Code != "AGENT_WINDOW_APPROVAL_TIMEOUT" ||
			!strings.Contains(commandError.Message, "notify-send") {
			t.Fatalf("error = %v", err)
		}
		if got := waitForFile(t, output); !strings.Contains(got, "--wait --action=default=Open -- Agent browser window") ||
			!strings.Contains(got, "its Chrome agent window") {
			t.Fatalf("notify-send args = %q", got)
		}
	})

	t.Run("审批通知的点击命令是 agent-window approve", func(t *testing.T) {
		stubNotifySend(t, notifySendWithActions)
		tool, args, detach, err := notifyCommand("Agent browser window", "Click to allow.",
			[]string{"--on-click", "'/bin/bctl' 'agent-window' 'approve' '0123456789abcdef'", "--group", "g"}, true)
		if err != nil || tool != "/bin/sh" || !detach || args[len(args)-1] != "'/bin/bctl' 'agent-window' 'approve' '0123456789abcdef'" {
			t.Fatalf("notifyCommand() = %q %q %v %v", tool, args, detach, err)
		}
	})
}
