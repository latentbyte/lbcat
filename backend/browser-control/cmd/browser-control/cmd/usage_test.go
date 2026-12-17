package cmd

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/usage"
	"github.com/spf13/cobra"
)

func countingReporter(t *testing.T) (*usage.Reporter, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(server.Close)
	dir := t.TempDir()
	r := &usage.Reporter{
		ConfigPath: filepath.Join(dir, "config.json"),
		StateDir:   filepath.Join(dir, "state"),
		Endpoint:   server.URL,
		Version:    "4.35.125",
		Client:     server.Client(),
		Getenv:     func(string) string { return "" },
		Now:        time.Now,
	}
	if err := usage.SetEnabled(r.ConfigPath, true); err != nil {
		t.Fatal(err)
	}
	return r, &hits
}

func TestReportUsageCountsOnlyCompletedWorkCommands(t *testing.T) {
	root := &cobra.Command{Use: "root"}
	run := func(*cobra.Command, []string) {}
	tabs := &cobra.Command{Use: "tabs"} // group with no action
	list := &cobra.Command{Use: "list", Run: run}
	tabs.AddCommand(list)
	ping := &cobra.Command{Use: "ping", Run: run}
	daemon := &cobra.Command{Use: "daemon"}
	status := &cobra.Command{Use: "status", Run: run}
	daemon.AddCommand(status)
	usageSetting := &cobra.Command{Use: "usage", Run: run}
	helped := &cobra.Command{Use: "helped", Run: run}
	helped.Flags().BoolP("help", "h", false, "")
	_ = helped.Flags().Set("help", "true")
	// cobra registers its completion commands hidden; Tab completion runs them on every press
	complete := &cobra.Command{Use: cobra.ShellCompRequestCmd, Hidden: true, Run: run}
	completeNoDesc := &cobra.Command{Use: cobra.ShellCompNoDescRequestCmd, Hidden: true, Run: run}
	root.AddCommand(tabs, ping, daemon, usageSetting, helped, complete, completeNoDesc)

	cases := []struct {
		name string
		cmd  *cobra.Command
		want int32
	}{
		{"leaf command", ping, 2},
		{"nested leaf command", list, 2},
		{"group help screen", tabs, 0},
		{"daemon lifecycle", status, 0},
		{"usage setting", usageSetting, 0},
		{"help flag", helped, 0},
		{"shell completion", complete, 0},
		{"shell completion without descriptions", completeNoDesc, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, hits := countingReporter(t)
			reportUsage(tc.cmd, r, true)
			if got := hits.Load(); got != tc.want {
				t.Fatalf("events = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestUsageCommandWritesTheSetting(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("DO_NOT_TRACK", "")
	t.Setenv("CI", "")
	for _, tc := range []struct{ arg, want string }{
		{"status", "usage counts: off\n"},
		{"on", "usage counts: on\n"},
		{"status", "usage counts: on\n"},
		{"off", "usage counts: off\n"},
	} {
		var out bytes.Buffer
		usageCmd.SetOut(&out)
		if err := usageCmd.RunE(usageCmd, []string{tc.arg}); err != nil {
			t.Fatalf("usage %s: %v", tc.arg, err)
		}
		if out.String() != tc.want {
			t.Fatalf("usage %s printed %q, want %q", tc.arg, out.String(), tc.want)
		}
	}
}

func TestReportUsageFailedCommandSendsAppActiveOnly(t *testing.T) {
	root := &cobra.Command{Use: "root"}
	ping := &cobra.Command{Use: "ping", Run: func(*cobra.Command, []string) {}}
	root.AddCommand(ping)

	r, hits := countingReporter(t)
	reportUsage(ping, r, false)
	if got := hits.Load(); got != 1 {
		t.Fatalf("events after a failed command = %d, want 1 (app-active)", got)
	}
	reportUsage(ping, r, false) // app-active already sent today
	if got := hits.Load(); got != 1 {
		t.Fatalf("events after a second failed command = %d, want 1", got)
	}
	reportUsage(ping, r, true)
	if got := hits.Load(); got != 2 {
		t.Fatalf("events after a completed command = %d, want 2", got)
	}

	// exclusions still apply to failures: an unknown command ends at the root, which has no action
	rr, rhits := countingReporter(t)
	reportUsage(root, rr, false)
	if got := rhits.Load(); got != 0 {
		t.Fatalf("events for a failed non-runnable command = %d, want 0", got)
	}
}
