package cmd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol/model"
	"github.com/spf13/cobra"
)

const hostile = "a\x1b]0;pwned\x07b\x1b[2Jc\x1b]52;c;c2V0IGJ5IHBhZ2U=\x07d\u009b31me\x7ff\rg\xff\n\th"

func assertTermSafe(t *testing.T, name, got string) {
	t.Helper()
	for _, bad := range []string{"\x1b", "\x07", "\u009b", "\x7f", "\r", "\xff"} {
		if strings.Contains(got, bad) {
			t.Errorf("%s output still has %q: %q", name, bad, got)
		}
	}
	if !strings.Contains(got, `\x1b]52;c;`) {
		t.Errorf("%s output does not show the escape visibly: %q", name, got)
	}
}

func TestTermSafe(t *testing.T) {
	t.Parallel()

	want := `a\x1b]0;pwned\x07b\x1b[2Jc\x1b]52;c;c2V0IGJ5IHBhZ2U=\x07d\u009b31me\x7ff\x0dg\xff` + "\n\th"
	if got := termSafe(hostile); got != want {
		t.Fatalf("termSafe() = %q, want %q", got, want)
	}
	if got := termSafe("plain ünïcode 文字\n\ttext"); got != "plain ünïcode 文字\n\ttext" {
		t.Fatalf("termSafe() changed clean text: %q", got)
	}
}

// every text printer of page data goes through termSafe
func TestTextPrintersEscapePageControlledText(t *testing.T) {
	text, _ := json.Marshal(hostile)
	for _, test := range []struct {
		name    string
		command *cobra.Command
		args    []string
		cmd     string
		resp    string
	}{
		{"page content", pageContentCmd, []string{"12"}, "page.content", `{"data":` + string(text) + `}`},
		{"page monitor read", pageMonitorReadCmd, []string{"12"}, "page.monitor.read",
			`{"data":{"tabId":12,"dropped":0,"entries":[{"time":1,"type":"console","level":"error","message":` + string(text) +
				`},{"time":2,"type":"navigation","url":` + string(text) + `}]}}`},
		{"page snapshot", pageSnapshotCmd, []string{"12"}, "page.snapshot",
			`{"data":{"title":` + string(text) + `,"url":` + string(text) + `,"elements":[{"ref":"e1","role":"link","name":"x","href":` + string(text) + `}],"total":1}}`},
		{"tabs get", tabsGetCmd, []string{"12"}, "tabs.get",
			`{"data":{"id":12,"title":` + string(text) + `,"url":` + string(text) + `,"active":true}}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			var stdout bytes.Buffer
			test.command.SetOut(&stdout)
			t.Cleanup(func() { test.command.SetOut(nil) })
			result := startPageCommandDaemon(t, map[string]json.RawMessage{test.cmd: json.RawMessage(test.resp)})
			if err := test.command.RunE(test.command, test.args); err != nil {
				t.Fatal(err)
			}
			waitPageCommandRequests(t, result)
			assertTermSafe(t, test.name, stdout.String())
		})
	}

	t.Run("tabs list", func(t *testing.T) {
		var out bytes.Buffer
		if err := printTabRows(&out, []model.Tab{{ID: 12, Title: hostile, URL: "https://a.test/" + hostile}}); err != nil {
			t.Fatal(err)
		}
		assertTermSafe(t, "tabs list", out.String())
	})

	t.Run("events", func(t *testing.T) {
		var out bytes.Buffer
		evt := model.Event{Type: model.EventTypeTabUpdated, Tab: &model.Tab{ID: 12, Title: hostile}}
		fmt.Fprintln(termSafeWriter{&out}, formatEvent(evt))
		assertTermSafe(t, "events", out.String())
	})
}
