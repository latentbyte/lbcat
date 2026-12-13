package cmd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/daemon"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/raise"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol/model"
)

func startTabListBrowsers(t *testing.T, count int, response json.RawMessage) <-chan pageCommandRequest {
	t.Helper()
	return startBrowsers(t, count, func(command string) json.RawMessage {
		if command == "agentWindow.status" {
			return json.RawMessage(`{"cmd":"error","error":{"code":"AGENT_WINDOW_MISSING","message":"Open or designate the agent window"}}`)
		}
		return response
	})
}

// tempStateDir 同 MkdirTemp，但避开过长的 TMPDIR：状态目录下要建 unix socket，路径上限约 107 字节，
// 深 TMPDIR（如 macOS 默认的 /var/folders/…）会让 bind 报 invalid argument。太长时依次退到用户主目录、/tmp。
func tempStateDir(t *testing.T, pattern string) string {
	t.Helper()
	bases := []string{""}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		bases = append(bases, home)
	}
	bases = append(bases, "/tmp")
	for _, base := range bases {
		dir, err := os.MkdirTemp(base, pattern)
		if err != nil {
			continue
		}
		if len(dir)+56 <= 100 {
			t.Cleanup(func() { _ = os.RemoveAll(dir) })
			return dir
		}
		_ = os.RemoveAll(dir)
	}
	t.Fatal("no temp dir short enough for socket paths under TMPDIR/home//tmp")
	return ""
}

// startBrowsers connects fake zen browsers that answer each command with reply(cmd)
func startBrowsers(t *testing.T, count int, reply func(command string) json.RawMessage) <-chan pageCommandRequest {
	t.Helper()
	stateDir := tempStateDir(t, "bc-human-")
	t.Setenv("XDG_STATE_HOME", stateDir)
	server := daemon.NewServer()
	server.IdleTimeout = 0
	if err := server.Listen(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = server.Serve(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("test daemon did not stop")
		}
		server.Shutdown()
	})
	requests := make(chan pageCommandRequest, 8)
	for i := 0; i < count; i++ {
		browser, err := net.Dial("unix", protocol.SocketPath())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = browser.Close() })
		if err := protocol.WriteJSON(browser, &protocol.Handshake{Type: protocol.MsgHandshake, Role: protocol.RoleBrowser, Browser: "zen"}); err != nil {
			t.Fatal(err)
		}
		if _, err := protocol.ReadFrame(browser); err != nil {
			t.Fatal(err)
		}
		go func() {
			for {
				env, err := protocol.ReadEnvelope(browser)
				if err != nil {
					return
				}
				var request pageCommandRequest
				if err := json.Unmarshal(env.Payload, &request); err != nil {
					t.Error(err)
					return
				}
				requests <- request
				if err := protocol.WriteEnvelope(browser, &protocol.Envelope{ID: env.ID, Type: protocol.MsgResponse, Payload: reply(request.Cmd)}); err != nil {
					return
				}
			}
		}()
	}
	return requests
}

func TestHumanTabsList(t *testing.T) {
	for _, test := range []struct {
		name         string
		browser      string
		count        int
		all          bool
		json         bool
		wantError    string
		wantBrowsers int
	}{
		{name: "无需代理窗口即可列出多个窗口的标签", count: 1, json: true, wantBrowsers: 1},
		{name: "文本列表包含标签信息", count: 1, wantBrowsers: 1},
		{name: "显式选择浏览器", count: 2, browser: "zen-02", json: true, wantBrowsers: 1},
		{name: "汇总所有浏览器", count: 2, all: true, json: true, wantBrowsers: 2},
		{name: "浏览器选择优先于汇总选项", count: 2, browser: "zen-02", all: true, json: true, wantBrowsers: 1},
		{name: "多个浏览器未指定目标时拒绝", count: 2, wantError: "multiple browsers connected"},
		{name: "未连接浏览器时报告错误", count: 0, wantError: "no browsers connected"},
	} {
		t.Run(test.name, func(t *testing.T) {
			command, _, err := rootCmd.Find([]string{"human", "tabs", "list"})
			if err != nil || command.RunE == nil || command.CommandPath() != "browser-control human tabs list" {
				t.Fatalf("human tabs list command missing: %v", err)
			}
			oldBrowser, oldJSON, oldSession, oldPersonal := flagBrowser, flagJSON, flagSession, flagPersonalTab
			flagBrowser, flagJSON, flagSession, flagPersonalTab = test.browser, test.json, "task-human", 42
			t.Cleanup(func() {
				flagBrowser, flagJSON, flagSession, flagPersonalTab = oldBrowser, oldJSON, oldSession, oldPersonal
				_ = command.Flags().Set("all-browsers", "false")
				command.SetOut(nil)
			})
			t.Setenv("BROWSER_CONTROL_SESSION", "task-env")
			if test.all {
				if err := command.Flags().Set("all-browsers", "true"); err != nil {
					t.Fatal(err)
				}
			}
			requests := startTabListBrowsers(t, test.count, json.RawMessage(`{"data":[{"id":42,"windowId":7,"title":"Example one","url":"https://example.com/one","active":true},{"id":43,"windowId":9,"title":"Example two","url":"https://example.com/two"}]}`))
			var output bytes.Buffer
			command.SetOut(&output)
			err = command.RunE(command, nil)
			if test.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), test.wantError) || output.Len() != 0 || len(requests) != 0 {
					t.Fatalf("error = %v, output = %q, requests = %d", err, output.String(), len(requests))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(requests) != test.wantBrowsers {
				t.Fatalf("requests = %d, want %d", len(requests), test.wantBrowsers)
			}
			for range test.wantBrowsers {
				request := <-requests
				if request.Cmd != "switcher.tabs.list" {
					t.Fatalf("command = %q", request.Cmd)
				}
				var args map[string]any
				if err := json.Unmarshal(request.Args, &args); err != nil {
					t.Fatal(err)
				}
				for _, field := range []string{"sessionId", "personalTabId", "allowFocus"} {
					if _, exists := args[field]; exists {
						t.Fatalf("human request includes %s", field)
					}
				}
			}
			if !test.json {
				if !strings.Contains(output.String(), "Example one") || !strings.Contains(output.String(), "https://example.com/two") {
					t.Fatalf("text output = %q", output.String())
				}
				return
			}
			var decoded struct {
				Cmd  string      `json:"cmd"`
				Data []model.Tab `json:"data"`
			}
			if err := json.Unmarshal(output.Bytes(), &decoded); err != nil {
				t.Fatal(err)
			}
			if decoded.Cmd != "switcher.tabs.list" || len(decoded.Data) != test.wantBrowsers*2 {
				t.Fatalf("output = %s", output.String())
			}
			if decoded.Data[0].WindowID != 7 || decoded.Data[1].WindowID != 9 {
				t.Fatalf("window metadata = %#v", decoded.Data)
			}
			if test.browser != "" && string(decoded.Data[0].BrowserID) != test.browser {
				t.Fatalf("selected browser = %s", decoded.Data[0].BrowserID)
			}
			if test.wantBrowsers == 2 && decoded.Data[0].BrowserID == decoded.Data[2].BrowserID {
				t.Fatalf("browser identities not distinct: %#v", decoded.Data)
			}
		})
	}
}

func TestTabsListUnicode(t *testing.T) {
	for _, test := range []struct {
		name  string
		title string
		want  string
	}{
		{name: "保留六十个中文字符", title: strings.Repeat("猫", 60), want: strings.Repeat("猫", 60)},
		{name: "保留边界处的完整表情", title: strings.Repeat("a", 56) + "😀end", want: strings.Repeat("a", 56) + "😀end"},
		{name: "按字符截断中文长标题", title: strings.Repeat("猫", 61), want: strings.Repeat("猫", 57) + "..."},
		{name: "按字符截断表情长标题", title: strings.Repeat("😀", 61), want: strings.Repeat("😀", 57) + "..."},
		{name: "保持英文长标题截断规则", title: strings.Repeat("a", 61), want: strings.Repeat("a", 57) + "..."},
	} {
		t.Run(test.name, func(t *testing.T) {
			response, err := json.Marshal(map[string]any{"data": []model.Tab{{ID: 42, Title: test.title, URL: "https://example.com"}}})
			if err != nil {
				t.Fatal(err)
			}
			startTabListBrowsers(t, 1, response)
			command := newTabsListCmd(true)
			var output bytes.Buffer
			command.SetOut(&output)
			if err := command.RunE(command, nil); err != nil {
				t.Fatal(err)
			}
			want := fmt.Sprintf("   %-12s %5d  %-60s  https://example.com\n", "zen-01", 42, test.want)
			if !utf8.Valid(output.Bytes()) || output.String() != want {
				t.Fatalf("text output = %q, want %q", output.String(), want)
			}
		})
	}
}

func TestHumanTabsListErrors(t *testing.T) {
	t.Run("拒绝多余的位置参数", func(t *testing.T) {
		command, _, err := rootCmd.Find([]string{"human", "tabs", "list"})
		if err != nil || command.Args == nil {
			t.Fatal("human tabs list argument validation missing")
		}
		if err := command.Args(command, []string{"unexpected"}); err == nil {
			t.Fatal("extra argument accepted")
		}
	})
	t.Run("扩展不支持切换器时返回原始错误", func(t *testing.T) {
		command, _, err := rootCmd.Find([]string{"human", "tabs", "list"})
		if err != nil || command.RunE == nil {
			t.Fatal("human tabs list command missing")
		}
		startTabListBrowsers(t, 1, json.RawMessage(`{"error":{"code":"UNKNOWN_COMMAND","message":"unsupported switcher command"}}`))
		if err := command.RunE(command, nil); err == nil || !strings.Contains(err.Error(), "UNKNOWN_COMMAND") {
			t.Fatalf("error = %v", err)
		}
	})
	t.Run("旧守护进程缺少能力时不发送标签请求", func(t *testing.T) {
		command, _, err := rootCmd.Find([]string{"human", "tabs", "list"})
		if err != nil || command.RunE == nil {
			t.Fatal("human tabs list command missing")
		}
		result := startPageCommandDaemon(t, map[string]json.RawMessage{"status": json.RawMessage(`{"data":{"pid":12}}`)})
		if err := command.RunE(command, nil); err == nil || !strings.Contains(err.Error(), "upgrade browser-control daemon") {
			t.Fatalf("error = %v", err)
		}
		requests := waitPageCommandRequests(t, result)
		if len(requests) != 1 || requests[0].Cmd != "status" {
			t.Fatalf("requests = %#v", requests)
		}
	})
	t.Run("普通列表仍要求代理窗口", func(t *testing.T) {
		requests := startTabListBrowsers(t, 1, json.RawMessage(`{"data":[]}`))
		binDir := t.TempDir()
		if err := os.WriteFile(filepath.Join(binDir, "notify.sh"), []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		t.Setenv("PATH", binDir)
		if err := tabsListCmd.RunE(tabsListCmd, nil); err == nil || !strings.Contains(err.Error(), "AGENT_WINDOW_MISSING") {
			t.Fatalf("error = %v", err)
		}
		if len(requests) != 1 || (<-requests).Cmd != "agentWindow.status" {
			t.Fatal("ordinary list did not enforce agent window")
		}
	})
}

func TestHumanTabsClose(t *testing.T) {
	command, _, err := rootCmd.Find([]string{"human", "tabs", "close"})
	if err != nil || command.RunE == nil || command.CommandPath() != "browser-control human tabs close" {
		t.Fatalf("human tabs close command missing: %v", err)
	}
	oldSession, oldPersonal := flagSession, flagPersonalTab
	flagSession, flagPersonalTab = "task-human", 42
	t.Cleanup(func() {
		flagSession, flagPersonalTab = oldSession, oldPersonal
		command.SetOut(nil)
	})
	requests := startTabListBrowsers(t, 1, json.RawMessage(`{"cmd":"switcher.tabs.close","data":{"tabId":42,"closed":true}}`))
	var output bytes.Buffer
	command.SetOut(&output)
	if err := command.RunE(command, []string{"42", "43"}); err != nil {
		t.Fatal(err)
	}
	if len(requests) != 2 {
		t.Fatalf("requests = %d", len(requests))
	}
	for _, want := range []float64{42, 43} {
		request := <-requests
		var args map[string]any
		if err := json.Unmarshal(request.Args, &args); err != nil {
			t.Fatal(err)
		}
		if request.Cmd != "switcher.tabs.close" || args["tabId"] != want {
			t.Fatalf("request = %s %#v", request.Cmd, args)
		}
		for _, field := range []string{"sessionId", "personalTabId"} {
			if _, exists := args[field]; exists {
				t.Fatalf("human request includes %s", field)
			}
		}
	}
	if output.String() != "closed tab 42\nclosed tab 43\n" {
		t.Fatalf("output = %q", output.String())
	}
}

func TestHumanTabsFocus(t *testing.T) {
	command, _, err := rootCmd.Find([]string{"human", "tabs", "focus"})
	if err != nil || command.RunE == nil || command.CommandPath() != "browser-control human tabs focus" {
		t.Fatalf("human tabs focus command missing: %v", err)
	}
	oldBrowser, oldSession := flagBrowser, flagSession
	flagBrowser, flagSession = "zen-02", "task-human"
	t.Cleanup(func() {
		flagBrowser, flagSession = oldBrowser, oldSession
		command.SetOut(nil)
	})
	useRecordingRaiser(t)
	requests := focusBrowsers(t, 2)
	var output bytes.Buffer
	command.SetOut(&output)
	if err := command.RunE(command, []string{"42"}); err != nil {
		t.Fatal(err)
	}
	request := focusRequest(t, requests)
	var args map[string]any
	if err := json.Unmarshal(request.Args, &args); err != nil {
		t.Fatal(err)
	}
	if args["tabId"] != float64(42) {
		t.Fatalf("request = %s %#v", request.Cmd, args)
	}
	for _, field := range []string{"sessionId", "allowFocus"} {
		if _, exists := args[field]; exists {
			t.Fatalf("human request includes %s", field)
		}
	}
	if output.String() != "focused tab 42 in window 3\n" {
		t.Fatalf("output = %q", output.String())
	}
}

// recordingRaiser stands in for the OS window raisers so tests never move real windows
type recordingRaiser struct{ raised *[]model.Tab }

func (recordingRaiser) Name() string { return "recording" }

func (r recordingRaiser) Locate(_ context.Context, tab model.Tab, _ []model.Tab) (func(context.Context) error, error) {
	return func(context.Context) error {
		*r.raised = append(*r.raised, tab)
		return nil
	}, nil
}

func useRecordingRaiser(t *testing.T) *[]model.Tab {
	t.Helper()
	var raised []model.Tab
	old := windowRaisers
	windowRaisers = func() []raise.Raiser { return []raise.Raiser{recordingRaiser{raised: &raised}} }
	t.Cleanup(func() { windowRaisers = old })
	return &raised
}

// focusRequest skips the tab listing that locates the window and returns the focus request
func focusRequest(t *testing.T, requests <-chan pageCommandRequest) pageCommandRequest {
	t.Helper()
	for {
		select {
		case request := <-requests:
			if request.Cmd == "switcher.tabs.focus" {
				return request
			}
		default:
			t.Fatal("no switcher.tabs.focus request")
		}
	}
}

// focusBrowsers answers focus and tab listing for tab 42 in window 3
func focusBrowsers(t *testing.T, count int) <-chan pageCommandRequest {
	t.Helper()
	return startBrowsers(t, count, func(command string) json.RawMessage {
		switch command {
		case "switcher.tabs.focus":
			return json.RawMessage(`{"cmd":"switcher.tabs.focus","data":{"tabId":42,"windowId":3}}`)
		case "switcher.tabs.list":
			return json.RawMessage(`{"cmd":"switcher.tabs.list","data":[{"id":42,"windowId":3,"title":"Create app","active":true},{"id":43,"windowId":3,"title":"Other"}]}`)
		}
		return json.RawMessage(`{"cmd":"error","error":{"code":"UNEXPECTED","message":"unexpected command"}}`)
	})
}

func TestHumanTabsFocusLink(t *testing.T) {
	command, _, err := rootCmd.Find([]string{"human", "tabs", "focus"})
	if err != nil {
		t.Fatal(err)
	}
	oldBrowser := flagBrowser
	flagBrowser = ""
	t.Cleanup(func() {
		flagBrowser = oldBrowser
		command.SetOut(nil)
	})

	t.Run("链接指定的浏览器聚焦后抬起其窗口", func(t *testing.T) {
		raised := useRecordingRaiser(t)
		requests := focusBrowsers(t, 2)
		var output bytes.Buffer
		command.SetOut(&output)
		if err := command.RunE(command, []string{"http://127.0.0.1:47823/tab/zen-02/42"}); err != nil {
			t.Fatal(err)
		}
		focusRequest(t, requests)
		if output.String() != "focused tab 42 in window 3\n" {
			t.Fatalf("output = %q", output.String())
		}
		if len(*raised) != 1 || (*raised)[0].BrowserID != "zen-02" || (*raised)[0].ID != 42 || (*raised)[0].Title != "Create app" {
			t.Fatalf("raised = %+v", *raised)
		}
	})

	t.Run("浏览器 ID 失效时按名称找到持有该标签的浏览器", func(t *testing.T) {
		raised := useRecordingRaiser(t)
		focusBrowsers(t, 1)
		command.SetOut(&bytes.Buffer{})
		if err := command.RunE(command, []string{"lbcat://tab/zen-07/42"}); err != nil {
			t.Fatal(err)
		}
		if len(*raised) != 1 || (*raised)[0].BrowserID != "zen-01" {
			t.Fatalf("raised = %+v", *raised)
		}
	})

	t.Run("失效 ID 对应多个同名浏览器都有该标签时报错", func(t *testing.T) {
		raised := useRecordingRaiser(t)
		focusBrowsers(t, 2)
		command.SetOut(&bytes.Buffer{})
		err := command.RunE(command, []string{"lbcat://tab/zen-07/42"})
		if err == nil || !strings.Contains(err.Error(), "several zen browsers") || len(*raised) != 0 {
			t.Fatalf("err = %v, raised = %+v", err, *raised)
		}
	})

	t.Run("失效 ID 对应的同名浏览器都没有该标签时报错", func(t *testing.T) {
		useRecordingRaiser(t)
		focusBrowsers(t, 1)
		err := command.RunE(command, []string{"lbcat://tab/zen-07/99"})
		if err == nil || !strings.Contains(err.Error(), "tab 99 not found") {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestTabsLink(t *testing.T) {
	t.Run("输出当前浏览器中该标签的链接", func(t *testing.T) {
		oldBrowser, oldSession := flagBrowser, flagSession
		flagBrowser, flagSession = "zen-02", ""
		t.Cleanup(func() {
			flagBrowser, flagSession = oldBrowser, oldSession
			tabsLinkCmd.SetOut(nil)
		})
		focusBrowsers(t, 2)
		var output bytes.Buffer
		tabsLinkCmd.SetOut(&output)
		if err := tabsLinkCmd.RunE(tabsLinkCmd, []string{"116"}); err != nil {
			t.Fatal(err)
		}
		if output.String() != "http://127.0.0.1:47823/tab/zen-02/116\n" {
			t.Fatalf("output = %q", output.String())
		}
	})
}
