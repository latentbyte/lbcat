package cmd

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

// 守护进程未运行时，status 仍要给出可解析的输出和下一步，而不是只有一行纯文本
func TestDaemonStatusWithoutDaemon(t *testing.T) {
	for _, test := range []struct {
		name               string
		wantLine, wantJSON bool
	}{
		{"json 输出可解析", true, true},
		{"文本输出说明状态", false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("XDG_STATE_HOME", t.TempDir())
			stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
			previousJSON := flagJSON
			flagJSON = test.wantJSON
			daemonStatusCmd.SetOut(stdout)
			daemonStatusCmd.SetErr(stderr)
			t.Cleanup(func() {
				flagJSON = previousJSON
				daemonStatusCmd.SetOut(nil)
				daemonStatusCmd.SetErr(nil)
			})

			if err := daemonStatusCmd.RunE(daemonStatusCmd, nil); err != nil {
				t.Fatalf("daemonStatusCmd.RunE() error = %v", err)
			}

			if test.wantJSON {
				var got struct {
					Cmd  string `json:"cmd"`
					Data struct {
						Running bool   `json:"running"`
						State   string `json:"state"`
					} `json:"data"`
				}
				if err := json.Unmarshal(stdout.Bytes(), &got); err != nil {
					t.Fatalf("--json 输出不是 JSON: %q (%v)", stdout.String(), err)
				}
				if got.Cmd != "daemon" || got.Data.Running || got.Data.State != "not running" {
					t.Fatalf("unexpected JSON: %#v", got)
				}
			} else if !strings.Contains(stdout.String(), "daemon: not running") {
				t.Fatalf("stdout = %q, want the status line", stdout.String())
			}

			if !strings.Contains(stderr.String(), "hint:") {
				t.Fatalf("stderr = %q, want the next step hint", stderr.String())
			}
		})
	}
}
