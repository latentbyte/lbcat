package cmd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/testhelper"
)

func TestParseScriptNameUsesMetadataBlock(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		name, code, want string
	}{
		{"忽略头部之前的名称注释", "// @name License note\n// ==UserScript==\n// @name Actual Script\n// ==/UserScript==\n", "Actual Script"},
		{"忽略元数据之后的名称注释", "// ==UserScript==\n// @namespace test\n// ==/UserScript==\n// @name Body note\n", ""},
		{"没有完整头部时不提取名称", "// ==UserScript==\n// @name Incomplete Script\n", ""},
		{"空名称不读取下一行", "// ==UserScript==\n// @name   \n// @namespace test\n// ==/UserScript==\n", ""},
		{"支持缩进和CRLF元数据", "\t// ==UserScript==\r\n\t//\t@name\t 中文 Script \r\n\t// ==/UserScript==\r\n", "中文 Script"},
		{"保留普通名称", "// ==UserScript==\n// @name Actual Script\n// ==/UserScript==\n", "Actual Script"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := parseScriptName([]byte(test.code)); got != test.want {
				t.Fatalf("parseScriptName() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestArchiveScriptUsesMetadataName(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BROWSER_CONTROL_SCRIPTS_DIR", dir)
	code := []byte("// @name License note\n// ==UserScript==\n// @name Actual Script\n// @namespace test\n// @version 1.0.0\n// ==/UserScript==\n")
	archiveScript(code)
	path := filepath.Join(dir, "actual-script.user.js")
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(code) {
		t.Fatal("archived source differs from original")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != filepath.Base(path) {
		t.Fatalf("archive entries = %v", entries)
	}
}

func TestScriptWatchProcess(t *testing.T) {
	if os.Getenv("BROWSER_CONTROL_WATCH_TEST_PROCESS") != "1" {
		return
	}
	flagBrowser = os.Getenv("BROWSER_CONTROL_WATCH_TEST_BROWSER")
	scriptWatchCmd.SetContext(context.Background())
	if err := scriptWatchCmd.Flags().Set("debounce", "1"); err != nil {
		t.Fatal(err)
	}
	if err := scriptWatchCmd.RunE(scriptWatchCmd, []string{os.Getenv("BROWSER_CONTROL_WATCH_TEST_DIR")}); err != nil {
		t.Fatal(err)
	}
}

func TestScriptWatchPushesFinalEdit(t *testing.T) {
	state := testhelper.TempStateDir(t, "watch-qa-")
	t.Setenv("XDG_STATE_HOME", state)
	if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", protocol.SocketPath())
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	type pushedScript struct{ target, code string }
	pushes := make(chan pushedScript, 16)
	failures := make(chan error, 16)
	firstResponse := make(chan struct{})
	releaseFirst := sync.OnceFunc(func() { close(firstResponse) })
	defer releaseFirst()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
				if _, err := protocol.ReadFrame(conn); err != nil {
					failures <- err
					return
				}
				if err := protocol.WriteJSON(conn, &protocol.HandshakeAck{Type: protocol.MsgHandshakeAck, ConnID: "cli-qa", Peers: []string{"synthetic-other", "synthetic-target"}}); err != nil {
					failures <- err
					return
				}
				env, err := protocol.ReadEnvelope(conn)
				if err != nil {
					failures <- err
					return
				}
				var request struct {
					Cmd  string `json:"cmd"`
					Args struct {
						Code string `json:"code"`
					} `json:"args"`
				}
				if err := json.Unmarshal(env.Payload, &request); err != nil {
					failures <- err
					return
				}
				if request.Cmd != "script.push" {
					failures <- fmt.Errorf("unexpected command %q", request.Cmd)
					return
				}
				pushes <- pushedScript{target: env.Target, code: request.Args.Code}
				if strings.HasSuffix(request.Args.Code, "revision1") {
					<-firstResponse
				}
				if err := protocol.WriteEnvelope(conn, &protocol.Envelope{ID: env.ID, Type: protocol.MsgResponse, Payload: json.RawMessage(`{"data":{"uuid":"qa-script","isNew":false}}`)}); err != nil {
					failures <- err
				}
			}()
		}
	}()
	dir := t.TempDir()
	path := filepath.Join(dir, "qa.user.js")
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	child := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestScriptWatchProcess$")
	child.Env = append(os.Environ(), "BROWSER_CONTROL_WATCH_TEST_PROCESS=1", "BROWSER_CONTROL_WATCH_TEST_DIR="+dir, "BROWSER_CONTROL_WATCH_TEST_BROWSER=synthetic-target")
	stderr, err := child.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = child.Wait() }()
	ready := make(chan struct{})
	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			if strings.HasPrefix(scanner.Text(), "Watching for changes in:") {
				close(ready)
				break
			}
		}
		for scanner.Scan() {
		}
	}()
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal("watcher not ready")
	}
	write := func(revision string) {
		t.Helper()
		if err := os.WriteFile(path, []byte("// ==UserScript==\n// @name QA\n// ==/UserScript==\n"+revision), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	waitRevision := func(revision string, wait time.Duration) {
		t.Helper()
		timer := time.NewTimer(wait)
		defer timer.Stop()
		for {
			select {
			case push := <-pushes:
				if push.target != "synthetic-target" {
					t.Fatalf("push target = %q", push.target)
				}
				if strings.HasSuffix(push.code, revision) {
					return
				}
			case err := <-failures:
				t.Fatal(err)
			case <-timer.C:
				t.Fatalf("revision %q was never pushed", revision)
			}
		}
	}
	write("revision1")
	waitRevision("revision1", 2*time.Second)
	write("revision2")
	write("revision3")
	if err := os.WriteFile(filepath.Join(dir, "other.user.js"), []byte("revision-other"), 0o600); err != nil {
		t.Fatal(err)
	}
	select {
	case push := <-pushes:
		t.Fatalf("overlapping push while first request is pending: %+v", push)
	case err := <-failures:
		t.Fatal(err)
	case <-time.After(1100 * time.Millisecond):
	}
	releaseFirst()
	wanted := map[string]bool{"revision3": true, "revision-other": true}
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	for len(wanted) > 0 {
		select {
		case push := <-pushes:
			if push.target != "synthetic-target" {
				t.Fatalf("push target = %q", push.target)
			}
			for revision := range wanted {
				if strings.HasSuffix(push.code, revision) {
					delete(wanted, revision)
				}
			}
		case err := <-failures:
			t.Fatal(err)
		case <-timer.C:
			t.Fatalf("final edits were never pushed: %v", wanted)
		}
	}
}

func TestScriptPushAllRequiresExplicitPath(t *testing.T) {
	t.Parallel()

	err := scriptPushAllCmd.Args(scriptPushAllCmd, nil)
	if err == nil {
		t.Fatal("expected missing path arg to fail")
	}
	if !strings.Contains(err.Error(), "accepts 1 arg(s), received 0") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParsePushResponse(t *testing.T) {
	t.Parallel()

	resp, err := parsePushResponse([]byte(`{"data":{"uuid":"abc-123","isNew":true,"errors":["warn"]}}`))
	if err != nil {
		t.Fatalf("parsePushResponse returned error: %v", err)
	}
	if resp.Data.UUID != "abc-123" {
		t.Fatalf("expected uuid abc-123, got %s", resp.Data.UUID)
	}
	if !resp.Data.IsNew {
		t.Fatal("expected isNew to be true")
	}
	if len(resp.Data.Errors) != 1 {
		t.Fatalf("expected 1 error, got %d", len(resp.Data.Errors))
	}
}

func TestCollectPushStatsCountsCreatedAndUpdated(t *testing.T) {
	t.Parallel()

	stats := collectPushStats([]pushResult{
		{Success: true, IsNew: true},
		{Success: true, IsNew: false},
		{Success: true, IsNew: false},
		{Success: false},
	})
	if stats.Created != 1 {
		t.Fatalf("expected 1 created result, got %d", stats.Created)
	}
	if stats.Updated != 2 {
		t.Fatalf("expected 2 updated results, got %d", stats.Updated)
	}
	if stats.Completed != 3 {
		t.Fatalf("expected 3 completed results, got %d", stats.Completed)
	}
	if stats.Failed != 1 {
		t.Fatalf("expected 1 failed result, got %d", stats.Failed)
	}
}

func TestScriptPushReloadTabs(t *testing.T) {
	for _, test := range []struct {
		name     string
		reload   bool
		commands []string
		want     map[string]any
		status   string
		wantErr  string
	}{
		{
			name:     "重新加载时携带任务会话与个人标签授权",
			reload:   true,
			commands: []string{"agentWindow.status", "script.push"},
			want: map[string]any{
				"enabled": true, "reloadTabs": true, "wait": "load", "timeoutMs": 10000.0,
				"sessionId": "task-123", "personalTabId": 42.0,
			},
		},
		{
			name:     "普通推送不带任务会话",
			commands: []string{"script.push"},
			want:     map[string]any{"enabled": true},
		},
		{
			name:     "没有代理窗口时重新加载推送不安装脚本",
			reload:   true,
			status:   `{"cmd":"error","error":{"code":"AGENT_WINDOW_MISSING","message":"missing"}}`,
			commands: []string{"agentWindow.status"},
			wantErr:  "AGENT_WINDOW_MISSING",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "x.user.js")
			if err := os.WriteFile(file, []byte("// ==UserScript==\n// @name x\n// ==/UserScript==\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			oldSession, oldPersonal := flagSession, flagPersonalTab
			flagSession, flagPersonalTab = "task-123", 42
			t.Cleanup(func() { flagSession, flagPersonalTab = oldSession, oldPersonal })
			setCommandFlags(t, scriptPushCmd, map[string]string{
				"no-save": "true", "reload-tabs": strconv.FormatBool(test.reload), "timeout": "10s",
			})
			responses := map[string]json.RawMessage{
				"script.push": json.RawMessage(`{"cmd":"script.push","data":{"uuid":"u1","isNew":false,"reloadedTabs":[101]}}`),
			}
			if test.status != "" {
				responses["agentWindow.status"] = json.RawMessage(test.status)
				// 缺少代理窗口会发桌面通知，测试中用空脚本顶替
				binDir := t.TempDir()
				if err := os.WriteFile(filepath.Join(binDir, "notify.sh"), []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
					t.Fatal(err)
				}
				t.Setenv("PATH", binDir)
			}
			result := startPageCommandDaemon(t, responses)
			err := scriptPushCmd.RunE(scriptPushCmd, []string{file})
			if test.wantErr == "" && err != nil {
				t.Fatal(err)
			}
			if test.wantErr != "" && (err == nil || !strings.Contains(err.Error(), test.wantErr)) {
				t.Fatalf("error = %v, want %s", err, test.wantErr)
			}
			requests := waitPageCommandRequests(t, result)
			var commands []string
			for _, request := range requests {
				commands = append(commands, request.Cmd)
			}
			if !slices.Equal(commands, test.commands) {
				t.Fatalf("commands = %v, want %v", commands, test.commands)
			}
			if test.want == nil {
				return
			}
			var args map[string]any
			if err := json.Unmarshal(requests[len(requests)-1].Args, &args); err != nil {
				t.Fatal(err)
			}
			delete(args, "code")
			if !reflect.DeepEqual(args, test.want) {
				t.Fatalf("args = %#v, want %#v", args, test.want)
			}
		})
	}
}

func TestScriptStatus(t *testing.T) {
	const response = `{"cmd":"script.status","data":{"userScriptsApi":true,"scriptingFallback":false,"enabled":true,"registration":{"state":"registered","scripts":57,"bootstrap":["scriptcat-inject","scriptcat-content","scriptcat-scripting"]},"listeners":{"message":false,"connect":false}}}`
	for _, test := range []struct {
		name string
		json bool
		want string
	}{
		{name: "文本输出汇总注入状态", want: `runner:       userScripts API
enabled:      yes
registration: registered, 57 scripts
bootstrap:    scriptcat-inject, scriptcat-content, scriptcat-scripting
listeners:    message no, connect no
`},
		{name: "JSON 输出原样返回扩展响应", json: true, want: response + "\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			previousJSON := flagJSON
			flagJSON = test.json
			var stdout bytes.Buffer
			scriptStatusCmd.SetOut(&stdout)
			t.Cleanup(func() {
				flagJSON = previousJSON
				scriptStatusCmd.SetOut(nil)
			})
			result := startPageCommandDaemon(t, map[string]json.RawMessage{"script.status": json.RawMessage(response)})
			if err := scriptStatusCmd.RunE(scriptStatusCmd, nil); err != nil {
				t.Fatal(err)
			}
			requests := waitPageCommandRequests(t, result)
			if len(requests) != 1 || requests[0].Cmd != "script.status" {
				t.Fatalf("requests = %#v", requests)
			}
			if stdout.String() != test.want {
				t.Fatalf("output = %q, want %q", stdout.String(), test.want)
			}
		})
	}
}

// the scripting fallback registers only the bootstrap: no userscript runs until Allow User Scripts is on
func TestFormatScriptStatusFallback(t *testing.T) {
	var s scriptStatus
	s.ScriptingFallback = true
	s.Registration.State = "unset"
	got := formatScriptStatus(s)
	if !strings.Contains(got, "runner:       none (userScripts API unavailable; turn on Allow User Scripts for LBcat)") ||
		!strings.Contains(got, "bootstrap:    none") || !strings.Contains(got, "enabled:      no") {
		t.Fatalf("output = %q", got)
	}
}

func TestArchiveScriptKeepsNonLatinNamesApart(t *testing.T) {
	script := func(name, body string) []byte {
		return []byte("// ==UserScript==\n// @name " + name + "\n// @namespace test\n// ==/UserScript==\n" + body)
	}
	archived := func(t *testing.T, dir string) map[string]string {
		t.Helper()
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		files := map[string]string{}
		for _, entry := range entries {
			data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
			if err != nil {
				t.Fatal(err)
			}
			files[entry.Name()] = string(data)
		}
		return files
	}

	t.Run("非拉丁名称的脚本互不覆盖", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("BROWSER_CONTROL_SCRIPTS_DIR", dir)
		first, second := script("百度 助手", "first"), script("谷歌 助手", "second")
		archiveScript(first)
		archiveScript(second)
		want := map[string]string{"百度-助手.user.js": string(first), "谷歌-助手.user.js": string(second)}
		if got := archived(t, dir); !reflect.DeepEqual(got, want) {
			t.Fatalf("archive = %q, want %q", got, want)
		}
	})

	t.Run("同一脚本继续使用旧文件名", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("BROWSER_CONTROL_SCRIPTS_DIR", dir)
		if err := os.WriteFile(filepath.Join(dir, "helper.user.js"), script("百度 Helper", "old"), 0o600); err != nil {
			t.Fatal(err)
		}
		updated := script("百度 Helper", "new")
		archiveScript(updated)
		if got, want := archived(t, dir), map[string]string{"helper.user.js": string(updated)}; !reflect.DeepEqual(got, want) {
			t.Fatalf("archive = %q, want %q", got, want)
		}
	})
}

func TestPushAllParallelReportsFailureReason(t *testing.T) {
	state := testhelper.TempStateDir(t, "push-all-")
	t.Setenv("XDG_STATE_HOME", state)
	if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", protocol.SocketPath())
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
				if _, err := protocol.ReadFrame(conn); err != nil {
					return
				}
				if err := protocol.WriteJSON(conn, &protocol.HandshakeAck{Type: protocol.MsgHandshakeAck, ConnID: "cli-qa", Peers: []string{"browser-a", "browser-b"}}); err != nil {
					return
				}
				env, err := protocol.ReadEnvelope(conn)
				if err != nil {
					return
				}
				_ = protocol.WriteEnvelope(conn, &protocol.Envelope{ID: env.ID, Type: protocol.MsgResponse, Payload: json.RawMessage(`{"error":{"code":"QA","message":"synthetic refusal"}}`)})
			}()
		}
	}()
	path := filepath.Join(t.TempDir(), "qa.user.js")
	if err := os.WriteFile(path, []byte("synthetic"), 0o600); err != nil {
		t.Fatal(err)
	}
	child := exec.Command(os.Args[0], "-test.run=^TestPushAllParallelProcess$")
	child.Env = append(os.Environ(), "BROWSER_CONTROL_PUSH_ALL_TEST_FILE="+path)
	output, _ := child.CombinedOutput()
	for _, browser := range []string{"browser-a", "browser-b"} {
		if want := "qa.user.js -> failed on " + browser + ": "; !strings.Contains(string(output), want) {
			t.Fatalf("missing %q in output:\n%s", want, output)
		}
	}
	if !strings.Contains(string(output), "synthetic refusal") {
		t.Fatalf("missing failure reason in output:\n%s", output)
	}
}

func TestPushAllParallelProcess(t *testing.T) {
	path := os.Getenv("BROWSER_CONTROL_PUSH_ALL_TEST_FILE")
	if path == "" {
		return
	}
	if err := scriptPushAllCmd.Flags().Set("parallel", "true"); err != nil {
		t.Fatal(err)
	}
	if err := scriptPushAllCmd.RunE(scriptPushAllCmd, []string{path}); err != nil {
		t.Fatal(err)
	}
}

// acceptPushes runs a fake daemon with two browsers that accepts every push and reports the pushed code
func acceptPushes(t *testing.T) <-chan string {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", testhelper.TempStateDir(t, "accept-"))
	if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", protocol.SocketPath())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	pushes := make(chan string, 64)
	serve := func(conn net.Conn) {
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		if _, err := protocol.ReadFrame(conn); err != nil {
			return
		}
		if err := protocol.WriteJSON(conn, &protocol.HandshakeAck{Type: protocol.MsgHandshakeAck, ConnID: "cli-qa", Peers: []string{"browser-a", "browser-b"}}); err != nil {
			return
		}
		for {
			env, err := protocol.ReadEnvelope(conn)
			if err != nil {
				return
			}
			var request struct {
				Args struct {
					Code string `json:"code"`
				} `json:"args"`
			}
			_ = json.Unmarshal(env.Payload, &request)
			pushes <- request.Args.Code
			if err := protocol.WriteEnvelope(conn, &protocol.Envelope{ID: env.ID, Type: protocol.MsgResponse, Payload: json.RawMessage(`{"data":{"uuid":"qa","isNew":true}}`)}); err != nil {
				return
			}
		}
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go serve(conn)
		}
	}()
	return pushes
}

func TestPushAllContinuesAfterOversizedScript(t *testing.T) {
	acceptPushes(t)
	dir := t.TempDir()
	for name, size := range map[string]int{"a": 10, "b": protocol.MaxFrameSize + 1, "c": 10} {
		if err := os.WriteFile(filepath.Join(dir, name+".user.js"), []byte(strings.Repeat("x", size)), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, flag := range []string{"all-browsers", "parallel"} {
		t.Run(flag, func(t *testing.T) {
			child := exec.Command(os.Args[0], "-test.run=^TestPushAllOversizedProcess$")
			child.Env = append(os.Environ(), "BROWSER_CONTROL_PUSH_BIG_TEST_DIR="+dir, "BROWSER_CONTROL_PUSH_BIG_TEST_FLAG="+flag)
			output, _ := child.CombinedOutput()
			// one oversized script on each of the two browsers
			for _, want := range []string{"Completed: 4\n", "Failed: 2\n", "frame too large", "2 operation(s) failed"} {
				if !strings.Contains(string(output), want) {
					t.Errorf("missing %q in output:\n%s", want, output)
				}
			}
			for _, script := range []string{"a.user.js", "c.user.js"} {
				if strings.Contains(string(output), script+" -> failed") {
					t.Errorf("%s failed:\n%s", script, output)
				}
			}
		})
	}
}

func TestPushAllOversizedProcess(t *testing.T) {
	dir := os.Getenv("BROWSER_CONTROL_PUSH_BIG_TEST_DIR")
	if dir == "" {
		return
	}
	if err := scriptPushAllCmd.Flags().Set(os.Getenv("BROWSER_CONTROL_PUSH_BIG_TEST_FLAG"), "true"); err != nil {
		t.Fatal(err)
	}
	if err := scriptPushAllCmd.RunE(scriptPushAllCmd, []string{dir}); err != nil {
		t.Fatal(err)
	}
}

func TestScriptWatchFollowsRecreatedFolder(t *testing.T) {
	pushes := acceptPushes(t)
	var mu sync.Mutex
	pushed := map[string]bool{}
	go func() {
		for code := range pushes {
			mu.Lock()
			pushed[code] = true
			mu.Unlock()
		}
	}()
	must := func(t *testing.T, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	waitFor := func(t *testing.T, what string, done func() bool) {
		t.Helper()
		for deadline := time.Now().Add(6 * time.Second); !done(); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("timed out waiting for %s", what)
			}
		}
	}
	// watch starts the command on dir and returns its output so far and its exit
	watch := func(t *testing.T, cwd, dir string) (func() string, <-chan error) {
		t.Helper()
		child := exec.Command(os.Args[0], "-test.run=^TestScriptWatchProcess$")
		child.Env = append(os.Environ(), "BROWSER_CONTROL_WATCH_TEST_PROCESS=1", "BROWSER_CONTROL_WATCH_TEST_DIR="+dir, "BROWSER_CONTROL_WATCH_TEST_BROWSER=browser-a")
		child.Dir = cwd
		log, err := os.Create(filepath.Join(t.TempDir(), "log"))
		must(t, err)
		child.Stdout, child.Stderr = log, log
		must(t, child.Start())
		exited := make(chan error, 1)
		go func() { exited <- child.Wait(); close(exited) }()
		t.Cleanup(func() { _ = child.Process.Kill(); <-exited; log.Close() })
		output := func() string {
			data, _ := os.ReadFile(log.Name())
			return string(data)
		}
		waitFor(t, "the watch to start", func() bool { return strings.Contains(output(), "Watching for changes in:") })
		return output, exited
	}

	for _, test := range []struct {
		name string
		// remove takes the folder away; each round then recreates it
		remove func(dir string, round int) error
		pause  time.Duration
	}{
		{"recreated at once", func(dir string, _ int) error { return os.RemoveAll(dir) }, 0},
		{"recreated later", func(dir string, _ int) error { return os.RemoveAll(dir) }, 300 * time.Millisecond},
		{"started inside", func(dir string, _ int) error { return os.RemoveAll(dir) }, 300 * time.Millisecond},
		{"started in the parent", func(dir string, _ int) error {
			if err := os.RemoveAll(dir); err != nil {
				return err
			}
			time.Sleep(300 * time.Millisecond)
			return os.RemoveAll(filepath.Dir(dir))
		}, 300 * time.Millisecond},
		{"through a symlink", func(dir string, _ int) error { return os.RemoveAll(dir) }, 300 * time.Millisecond},
		{"renamed away", func(dir string, round int) error {
			return os.Rename(dir, fmt.Sprintf("%s-old-%d", dir, round))
		}, 300 * time.Millisecond},
		{"parent removed too", func(dir string, _ int) error { return os.RemoveAll(filepath.Dir(dir)) }, 300 * time.Millisecond},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			dir := filepath.Join(t.TempDir(), "build", "dist")
			script := filepath.Join(dir, "a.user.js")
			expect := func(revision string) {
				t.Helper()
				code := t.Name() + revision
				waitFor(t, "a push of "+revision, func() bool { mu.Lock(); defer mu.Unlock(); return pushed[code] })
			}
			write := func(path, revision string) { t.Helper(); must(t, os.WriteFile(path, []byte(t.Name()+revision), 0o600)) }
			must(t, os.MkdirAll(dir, 0o755))
			write(script, "initial")
			cwd, target := "", dir
			switch test.name {
			case "started inside":
				cwd, target = dir, "."
			case "started in the parent":
				cwd = filepath.Dir(dir)
			case "through a symlink":
				target = filepath.Join(t.TempDir(), "link")
				must(t, os.Symlink(dir, target))
			}
			output, _ := watch(t, cwd, target)
			write(script, "edited")
			expect("edited")
			for round := range 2 {
				must(t, test.remove(dir, round))
				time.Sleep(test.pause)
				must(t, os.MkdirAll(dir, 0o755))
				revision := fmt.Sprintf("round %d ", round)
				write(script, revision+"recreated")
				expect(revision + "recreated")
				write(script, revision+"edited")
				expect(revision + "edited")
				write(script+".tmp", revision+"renamed")
				must(t, os.Rename(script+".tmp", script))
				expect(revision + "renamed")
			}
			if !strings.Contains(output(), "Folder removed") {
				t.Fatalf("removal was not reported:\n%s", output())
			}
		})
	}

	t.Run("replaced by a file", func(t *testing.T) {
		t.Parallel()
		dir := filepath.Join(t.TempDir(), "dist")
		must(t, os.Mkdir(dir, 0o755))
		output, exited := watch(t, "", dir)
		must(t, os.Remove(dir))
		must(t, os.WriteFile(dir, nil, 0o600))
		select {
		case err := <-exited:
			if err == nil || !strings.Contains(output(), "not a directory") {
				t.Fatalf("exit = %v, output:\n%s", err, output())
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("watch kept running:\n%s", output())
		}
	})
}
