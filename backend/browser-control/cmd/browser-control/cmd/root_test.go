package cmd

import (
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol"
	"github.com/spf13/cobra"
)

func TestBrowserPeersFiltersCLIConnections(t *testing.T) {
	t.Parallel()

	got := browserPeers([]string{"cli-28", "zen-09", "chrome-01", "cli-29"})
	want := []string{"zen-09", "chrome-01"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("browserPeers() = %#v, want %#v", got, want)
	}
}

func TestResolveBrowserIgnoresCLIConnections(t *testing.T) {
	t.Parallel()

	got, err := resolveBrowser([]string{"cli-28", "zen-09"})
	if err != nil {
		t.Fatalf("resolveBrowser() error = %v", err)
	}
	if got != "zen-09" {
		t.Fatalf("resolveBrowser() = %q, want zen-09", got)
	}
}

func TestResolveBrowserAcceptsNameAndEnvironment(t *testing.T) {
	peers := []string{"cli-01", "zen-11", "chrome-01", "chrome-02"}
	for _, test := range []struct {
		name, flag, env, want, err string
	}{
		{"环境变量按浏览器名选择", "", "zen", "zen-11", ""},
		{"参数优先于环境变量", "chrome-02", "zen", "chrome-02", ""},
		{"同名多个连接时要求精确 ID", "chrome", "", "", "multiple chrome browsers"},
		{"未指定且多个连接时提示环境变量", "", "", "", "BROWSER_CONTROL_BROWSER"},
	} {
		t.Run(test.name, func(t *testing.T) {
			previous := flagBrowser
			flagBrowser = test.flag
			t.Cleanup(func() { flagBrowser = previous })
			t.Setenv("BROWSER_CONTROL_BROWSER", test.env)
			got, err := resolveBrowser(peers)
			if test.err != "" {
				if err == nil || !strings.Contains(err.Error(), test.err) {
					t.Fatalf("err = %v, want %q", err, test.err)
				}
				return
			}
			if err != nil || got != test.want {
				t.Fatalf("got %q, %v; want %q", got, err, test.want)
			}
		})
	}
}

func TestSessionHandleRoutesBrowser(t *testing.T) {
	peers := []string{"cli-01", "zen-11", "chrome-01"}
	for _, test := range []struct {
		name, flagSession, envSession, flagBrowser, envBrowser, wantBrowser, wantSession string
	}{
		{"会话前缀选择浏览器", "", "zen:ab12cd34", "", "", "zen-11", "ab12cd34"},
		{"参数会话优先于环境变量", "chrome:ff00ff00", "zen:ab12cd34", "", "", "chrome-01", "ff00ff00"},
		{"显式浏览器优先于会话前缀", "", "zen:ab12cd34", "chrome", "", "chrome-01", "ab12cd34"},
		{"浏览器环境变量优先于会话前缀", "", "zen:ab12cd34", "", "chrome", "chrome-01", "ab12cd34"},
		{"无前缀的旧会话保持原样", "", "0b8f-uuid", "zen", "", "zen-11", "0b8f-uuid"},
	} {
		t.Run(test.name, func(t *testing.T) {
			previousSession, previousBrowser := flagSession, flagBrowser
			flagSession, flagBrowser = test.flagSession, test.flagBrowser
			t.Cleanup(func() { flagSession, flagBrowser = previousSession, previousBrowser })
			t.Setenv("BROWSER_CONTROL_SESSION", test.envSession)
			t.Setenv("BROWSER_CONTROL_BROWSER", test.envBrowser)
			got, err := resolveBrowser(peers)
			if err != nil || got != test.wantBrowser {
				t.Fatalf("resolveBrowser() = %q, %v; want %q", got, err, test.wantBrowser)
			}
			if id := sessionFromFlag(); id != test.wantSession {
				t.Fatalf("sessionFromFlag() = %q, want %q", id, test.wantSession)
			}
		})
	}
}

// a new user who has not opened a browser with LBcat sees "no browsers connected"; the CLI says what to do next
func TestErrorHintForNoBrowsers(t *testing.T) {
	t.Setenv("BROWSER_CONTROL_BROWSER", "")
	t.Setenv("BROWSER_CONTROL_SESSION", "")
	_, resolveErr := resolveBrowser([]string{"cli-28"})
	for name, err := range map[string]error{
		"CLI 解析浏览器时无浏览器": resolveErr,
		"SDK 返回的包装错误":    fmt.Errorf("listing tabs: %w", browsercontrol.ErrNoBrowsers),
	} {
		t.Run(name, func(t *testing.T) {
			if err == nil || !strings.Contains(err.Error(), "no browsers connected") {
				t.Fatalf("error = %v, want no browsers connected", err)
			}
			hint := errorHint(err)
			if !strings.Contains(hint, "`browser-control doctor`") || !strings.Contains(hint, "LBcat") {
				t.Fatalf("errorHint() = %q, want the LBcat browser step and doctor", hint)
			}
		})
	}
	if hint := errorHint(errors.New("tab 5 not found")); hint != "" {
		t.Fatalf("errorHint() = %q for an unrelated error, want none", hint)
	}
}

// a page refused by LBcat domain rules names the host and tells the agent where the user changes the rules
func TestErrorHintForDomainBlocked(t *testing.T) {
	blocked := &cli.CommandError{Code: "DOMAIN_BLOCKED", Message: "example.com is blocked by LBcat domain rules"}
	for name, err := range map[string]error{
		"扩展直接返回":   blocked,
		"命令包装后的错误": fmt.Errorf("page screenshot failed: %w", blocked),
	} {
		t.Run(name, func(t *testing.T) {
			if !strings.Contains(err.Error(), "DOMAIN_BLOCKED: example.com is blocked") {
				t.Fatalf("error = %q, want the code and blocked host", err)
			}
			hint := errorHint(err)
			if hint != "edit Domain rules in LBcat options, or allow it from the LBcat popup" {
				t.Fatalf("errorHint() = %q, want the domain rules hint", hint)
			}
		})
	}
	if hint := errorHint(&cli.CommandError{Code: "TAB_NOT_FOUND", Message: "tab 5"}); hint != "" {
		t.Fatalf("errorHint() = %q for another command error, want none", hint)
	}
}

// Execute returns the error so main exits nonzero, and prints the hint on stderr
func TestExecuteReturnsDomainBlocked(t *testing.T) {
	blocked := &cli.CommandError{Code: "DOMAIN_BLOCKED", Message: "example.com is blocked by LBcat domain rules"}
	probe := &cobra.Command{Use: "domain-blocked-probe", Hidden: true, RunE: func(*cobra.Command, []string) error { return blocked }}
	rootCmd.AddCommand(probe)
	t.Cleanup(func() { rootCmd.RemoveCommand(probe); rootCmd.SetArgs(nil) })
	rootCmd.SetArgs([]string{"domain-blocked-probe"})
	rootCmd.SetErr(io.Discard)
	t.Cleanup(func() { rootCmd.SetErr(nil) })
	stderr := captureStderr(t, func() {
		if err := Execute(); !errors.Is(err, blocked) {
			t.Fatalf("Execute() = %v, want the DOMAIN_BLOCKED error", err)
		}
	})
	if !strings.Contains(stderr, "hint: edit Domain rules in LBcat options") {
		t.Fatalf("stderr = %q, want the domain rules hint", stderr)
	}
}

func captureStderr(t *testing.T, run func()) string {
	t.Helper()
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	original := os.Stderr
	os.Stderr = writer
	defer func() { os.Stderr = original }()
	run()
	_ = writer.Close()
	out, _ := io.ReadAll(reader)
	return string(out)
}

func TestMistypedSubcommandFails(t *testing.T) {
	strictGroups(rootCmd)
	for _, path := range [][]string{{"script"}, {"page"}, {"page", "monitor"}, {"tabs"}} {
		group, _, err := rootCmd.Find(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Run(group.CommandPath()+" 打错子命令时应报错", func(t *testing.T) {
			err := group.ValidateArgs([]string{"pusj"})
			if !group.Runnable() || err == nil || !strings.Contains(err.Error(), `unknown command "pusj"`) {
				t.Fatalf("runnable = %v, err = %v, want an unknown command error", group.Runnable(), err)
			}
			if err := group.ValidateArgs(nil); err != nil {
				t.Fatalf("bare group = %v, want help without an error", err)
			}
			if countsAsCommand(group) {
				t.Fatal("a group's help screen must not count as a completed command")
			}
		})
	}
}

func TestGroupHelpAndCompletionTypos(t *testing.T) {
	rootCmd.InitDefaultCompletionCmd()
	strictGroups(rootCmd)
	script, _, err := rootCmd.Find([]string{"script"})
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"help"}, {"help", "push"}} {
		if err := script.ValidateArgs(args); err != nil {
			t.Fatalf("script %v = %v, want help", args, err)
		}
	}
	completion, _, err := rootCmd.Find([]string{"completion"})
	if err != nil {
		t.Fatal(err)
	}
	if err := completion.ValidateArgs([]string{"zz"}); err == nil {
		t.Fatal("completion zz succeeded, want an unknown command error")
	}
}
