package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

func writeDoctorFile(t *testing.T, path string, data []byte, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, mode); err != nil {
		t.Fatal(err)
	}
}

func doctorManifest(t *testing.T, style, path string) []byte {
	t.Helper()
	reg := extensions[0]
	info := browserInfo{manifestStyle: style}
	browser := "chrome"
	if style == "firefox" {
		browser = "firefox"
	}
	data, err := buildManifestData(info, browser, path, "", false, "", nil, reg)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func layoutDirs(home, goos string) func(string, browserInfo) ([]string, error) {
	return func(_ string, info browserInfo) ([]string, error) {
		return defaultManifestDirs(home, goos, info), nil
	}
}

func checkByName(t *testing.T, checks []doctorCheck, name string) doctorCheck {
	t.Helper()
	for _, c := range checks {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no %q check in %+v", name, checks)
	return doctorCheck{}
}

func TestDoctorLinuxLayoutAllGood(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, ".local", "bin", "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o755)
	writeDoctorFile(t, filepath.Join(home, ".config/google-chrome/NativeMessagingHosts", protocol.HostName+".json"),
		doctorManifest(t, "chrome", shim), 0o644)
	writeDoctorFile(t, filepath.Join(home, ".mozilla/native-messaging-hosts", protocol.HostName+".json"),
		doctorManifest(t, "firefox", shim), 0o644)

	status := `{"cmd":"script.status","data":{"extensionVersion":"` + protocol.Version + `"}}`
	startPageCommandDaemon(t, map[string]json.RawMessage{"script.status": json.RawMessage(status)})
	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   protocol.SocketPath(),
		connect:      connectPeers,
	})

	for _, c := range checks {
		if c.Status != doctorOK {
			t.Fatalf("check %s = %+v, want ok", c.Name, c)
		}
	}
	if got := checkByName(t, checks, "extension").Detail; !strings.Contains(got, "zen-01") {
		t.Fatalf("extension detail = %q, want connected browser", got)
	}
	checkByName(t, checks, "manifest chrome")
	checkByName(t, checks, "manifest firefox")
}

func TestDoctorMacOSLayoutReportsFixes(t *testing.T) {
	home := t.TempDir()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	shim := filepath.Join(home, "bin", "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o755)
	// chrome manifest points at a shim that was since removed
	writeDoctorFile(t, filepath.Join(home, "Library/Application Support/Google/Chrome/NativeMessagingHosts", protocol.HostName+".json"),
		doctorManifest(t, "chrome", filepath.Join(home, "old", "lbcat-shim")), 0o644)
	// zen profile exists but install never ran
	if err := os.MkdirAll(filepath.Join(home, "Library/Application Support/zen"), 0o755); err != nil {
		t.Fatal(err)
	}

	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "darwin"),
		socketPath:   protocol.SocketPath(),
		connect:      connectPeers,
	})

	chrome := checkByName(t, checks, "manifest chrome")
	if chrome.Status != doctorFail || !strings.Contains(chrome.Fix, "browser-control install") {
		t.Fatalf("chrome = %+v, want fail with install fix", chrome)
	}
	zen := checkByName(t, checks, "manifest zen")
	if zen.Status != doctorFail || !strings.Contains(zen.Fix, "browser-control install") {
		t.Fatalf("zen = %+v, want fail with install fix", zen)
	}
	// the shim starts the daemon on demand, so a closed browser is an extension failure, not a daemon one
	if daemon := checkByName(t, checks, "daemon"); daemon.Status != doctorSkip {
		t.Fatalf("daemon = %+v, want skip without a socket", daemon)
	}
	if ext := checkByName(t, checks, "extension"); ext.Status != doctorFail || ext.Fix == "" {
		t.Fatalf("extension = %+v, want fail with fix", ext)
	}
}

func TestDoctorMissingShimAndBrowsers(t *testing.T) {
	home := t.TempDir()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return "", errors.New("lbcat-shim not found") },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   protocol.SocketPath(),
		connect:      connectPeers,
		goos:         "linux",
	})
	if shim := checkByName(t, checks, "shim"); shim.Status != doctorFail || !strings.Contains(shim.Fix, "Homebrew on Linux") ||
		strings.Contains(shim.Fix, "macOS") {
		t.Fatalf("shim = %+v, want fail with a Linux install fix", shim)
	}
	if m := checkByName(t, checks, "manifests"); m.Status != doctorFail || !strings.Contains(m.Fix, "install the tools first") {
		t.Fatalf("manifests = %+v, want fail pointing at the shim first", m)
	}
}

func TestInstallToolsFixByOS(t *testing.T) {
	if fix := installToolsFix("darwin"); !strings.Contains(fix, "on macOS") || strings.Contains(fix, "Linux") {
		t.Fatalf("darwin fix = %q", fix)
	}
	if fix := installToolsFix("linux"); !strings.Contains(fix, "brew install latentbyte/tap/lbcat") ||
		!strings.Contains(fix, "just browser-control-install") || strings.Contains(fix, "macOS") {
		t.Fatalf("linux fix = %q", fix)
	}
}

func TestDoctorManifestRejectsWrongHostAndEmptyOrigins(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o755)
	data, _ := json.Marshal(chromeManifest{Name: protocol.HostName, Path: shim, Type: "stdio"})
	writeDoctorFile(t, filepath.Join(home, ".config/chromium/NativeMessagingHosts", protocol.HostName+".json"), data, 0o644)

	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   filepath.Join(home, "none.sock"),
		connect:      connectPeers,
	})
	if c := checkByName(t, checks, "manifest chromium"); c.Status != doctorFail || !strings.Contains(c.Detail, "allowed") {
		t.Fatalf("chromium = %+v, want fail naming the empty allowed list", c)
	}
}

func TestDoctorManifestRejectsMalformedOrigins(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o755)
	data, _ := json.Marshal(chromeManifest{
		Name:           protocol.HostName,
		Path:           shim,
		Type:           "stdio",
		AllowedOrigins: []string{"chrome-extension://kahoajflpencacfboacdkmhldlehmbpa/", "chrome-extension://explicitid"},
	})
	writeDoctorFile(t, filepath.Join(home, ".config/chromium/NativeMessagingHosts", protocol.HostName+".json"), data, 0o644)

	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   filepath.Join(home, "none.sock"),
		connect:      connectPeers,
	})
	if c := checkByName(t, checks, "manifest chromium"); c.Status != doctorFail || !strings.Contains(c.Detail, "chrome-extension://explicitid") {
		t.Fatalf("chromium = %+v, want fail naming the malformed origin", c)
	}
}

func TestWriteDoctorReport(t *testing.T) {
	checks := []doctorCheck{
		{Name: "shim", Status: doctorOK, Detail: "/x/lbcat-shim"},
		{Name: "daemon", Status: doctorFail, Detail: "no socket", Fix: "open the browser"},
	}
	var out bytes.Buffer
	if err := writeDoctorReport(&out, checks, false); err != nil {
		t.Fatal(err)
	}
	want := "ok    shim               /x/lbcat-shim\nFAIL  daemon             no socket\n      fix: open the browser\n"
	if out.String() != want {
		t.Fatalf("report = %q, want %q", out.String(), want)
	}

	out.Reset()
	if err := writeDoctorReport(&out, checks, true); err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Cmd  string        `json:"cmd"`
		Data []doctorCheck `json:"data"`
	}
	if err := json.Unmarshal(out.Bytes(), &decoded); err != nil || decoded.Cmd != "doctor" || len(decoded.Data) != 2 {
		t.Fatalf("json = %s (%v)", out.String(), err)
	}
}

func TestDoctorStaleSocketFailsDaemon(t *testing.T) {
	home := t.TempDir()
	sock := filepath.Join(home, "browser-control.sock")
	writeDoctorFile(t, sock, nil, 0o600)
	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return "", errors.New("lbcat-shim not found") },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   sock,
		connect:      func() ([]doctorPeer, error) { return nil, errors.New("connection refused\nhint: start it") },
	})
	daemon := checkByName(t, checks, "daemon")
	if daemon.Status != doctorFail || daemon.Detail != "connection refused" || !strings.Contains(daemon.Fix, "--background") {
		t.Fatalf("daemon = %+v, want fail with background start fix", daemon)
	}
	if ext := checkByName(t, checks, "extension"); ext.Status != doctorSkip {
		t.Fatalf("extension = %+v, want skip while the daemon is unreachable", ext)
	}
}

func TestDoctorShimNotExecutableAndFirefoxWithoutIDs(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, "my bin", "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o644)
	data, _ := json.Marshal(firefoxManifest{Name: protocol.HostName, Path: shim, Type: "stdio"})
	writeDoctorFile(t, filepath.Join(home, ".mozilla/native-messaging-hosts", protocol.HostName+".json"), data, 0o644)

	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "linux"),
		socketPath:   filepath.Join(home, "none.sock"),
		connect:      connectPeers,
	})
	if c := checkByName(t, checks, "shim"); c.Status != doctorFail || c.Fix != "chmod +x '"+shim+"'" {
		t.Fatalf("shim = %+v, want fail with quoted chmod fix", c)
	}
	if c := checkByName(t, checks, "manifest firefox"); c.Status != doctorFail || !strings.Contains(c.Detail, "allowed") {
		t.Fatalf("firefox = %+v, want fail naming the empty allowed list", c)
	}
}

func TestDoctorMacOSZenAcceptsEitherProfileDir(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, "lbcat-shim")
	writeDoctorFile(t, shim, []byte("#!/bin/sh\n"), 0o755)
	if err := os.MkdirAll(filepath.Join(home, "Library/Application Support/zen"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeDoctorFile(t, filepath.Join(home, "Library/Application Support/Zen/NativeMessagingHosts", protocol.HostName+".json"),
		doctorManifest(t, "firefox", shim), 0o644)

	checks := runDoctor(doctorEnv{
		findShim:     func() (string, error) { return shim, nil },
		manifestDirs: layoutDirs(home, "darwin"),
		socketPath:   filepath.Join(home, "none.sock"),
		connect:      connectPeers,
	})
	if c := checkByName(t, checks, "manifest zen"); c.Status != doctorOK {
		t.Fatalf("zen = %+v, want ok from the second profile dir", c)
	}
}

// manifests written before the stable path was used still name a Homebrew version that an upgrade removed
func TestDoctorRepairsVersionedShimPath(t *testing.T) {
	setup := func(t *testing.T, data func(shim string) []byte) (string, string, func() doctorCheck) {
		t.Helper()
		home, prefix := t.TempDir(), t.TempDir()
		brewLayout(t, prefix, "2.0.0")
		stable := filepath.Join(prefix, "bin/lbcat-shim")
		manifest := filepath.Join(home, ".config/google-chrome/NativeMessagingHosts", protocol.HostName+".json")
		writeDoctorFile(t, manifest, data(filepath.Join(prefix, "Cellar/lbcat/1.0.0/bin/lbcat-shim")), 0o644)
		return manifest, stable, func() doctorCheck {
			return checkByName(t, runDoctor(doctorEnv{
				findShim:     func() (string, error) { return stable, nil },
				manifestDirs: layoutDirs(home, "linux"),
				socketPath:   filepath.Join(home, "none.sock"),
				connect:      connectPeers,
			}), "manifest chrome")
		}
	}

	t.Run("改写为稳定路径并保留自定义扩展 ID", func(t *testing.T) {
		custom := "chrome-extension://" + strings.Repeat("a", 32) + "/"
		path, stable, check := setup(t, func(shim string) []byte {
			data, err := json.Marshal(chromeManifest{
				Name: protocol.HostName, Description: "d", Path: shim, Type: "stdio", AllowedOrigins: []string{custom},
			})
			if err != nil {
				t.Fatal(err)
			}
			return data
		})
		if c := check(); c.Status != doctorOK || !strings.Contains(c.Detail, "repaired") {
			t.Fatalf("chrome = %+v, want ok and a note about the repair", c)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var m chromeManifest
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		if m.Path != stable || m.Type != "stdio" || m.Description != "d" || len(m.AllowedOrigins) != 1 || m.AllowedOrigins[0] != custom {
			t.Fatalf("manifest = %+v, want only the path changed to %s", m, stable)
		}
		if c := check(); c.Status != doctorOK || strings.Contains(c.Detail, "repaired") {
			t.Fatalf("second run = %+v, want ok with nothing left to repair", c)
		}
	})

	t.Run("其他原因缺失的 shim 只报告不改写", func(t *testing.T) {
		gone := filepath.Join(t.TempDir(), "old/lbcat-shim")
		path, _, check := setup(t, func(string) []byte { return doctorManifest(t, "chrome", gone) })
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if c := check(); c.Status != doctorFail {
			t.Fatalf("chrome = %+v, want fail", c)
		}
		if after, _ := os.ReadFile(path); !bytes.Equal(before, after) {
			t.Fatalf("manifest changed to %s", after)
		}
	})
}

func TestDoctorVersionsFlagMismatch(t *testing.T) {
	t.Run("扩展比 CLI 新时提示升级 CLI，并列出两边版本", func(t *testing.T) {
		home := t.TempDir()
		sock := filepath.Join(home, "browser-control.sock")
		writeDoctorFile(t, sock, nil, 0o600)
		checks := runDoctor(doctorEnv{
			findShim:     func() (string, error) { return "", errors.New("lbcat-shim not found") },
			manifestDirs: layoutDirs(home, "linux"),
			socketPath:   sock,
			connect: func() ([]doctorPeer, error) {
				return []doctorPeer{{ID: "chrome-01", ExtensionVersion: "99.0.0"}, {ID: "cli-01"}}, nil
			},
		})
		versions := checkByName(t, checks, "versions")
		want := "cli " + protocol.Version + ", extension 99.0.0 (chrome-01)"
		if versions.Status != doctorWarn || versions.Detail != want || !strings.Contains(versions.Fix, "brew upgrade lbcat") {
			t.Fatalf("versions = %+v, want warn %q with a brew upgrade fix", versions, want)
		}
	})

	t.Run("扩展不应答版本查询时报告未知版本", func(t *testing.T) {
		startPageCommandDaemon(t, map[string]json.RawMessage{"script.status": nil})
		peers, err := connectPeers()
		if err != nil {
			t.Fatal(err)
		}
		if len(peers) != 1 || peers[0].ID != "zen-01" || peers[0].ExtensionVersion != "" {
			t.Fatalf("peers = %+v, want zen-01 with an unknown version", peers)
		}
	})

	t.Run("没有 agent 窗口时也能读到扩展版本", func(t *testing.T) {
		status := `{"cmd":"script.status","data":{"extensionVersion":"4.35.53"}}`
		startPageCommandDaemon(t, map[string]json.RawMessage{
			"script.status":      json.RawMessage(status),
			"agentWindow.status": nil,
		})
		peers, err := connectPeers()
		if err != nil {
			t.Fatal(err)
		}
		if len(peers) != 1 || peers[0].ExtensionVersion != "4.35.53" {
			t.Fatalf("peers = %+v, want the version from script.status", peers)
		}
	})

	t.Run("旧扩展的脚本状态不带版本时改问 agent 窗口状态", func(t *testing.T) {
		startPageCommandDaemon(t, map[string]json.RawMessage{
			"script.status":      json.RawMessage(`{"cmd":"script.status","data":{}}`),
			"agentWindow.status": json.RawMessage(`{"cmd":"agentWindow.status","data":{"extensionVersion":"4.35.53"}}`),
		})
		peers, err := connectPeers()
		if err != nil {
			t.Fatal(err)
		}
		if len(peers) != 1 || peers[0].ExtensionVersion != "4.35.53" {
			t.Fatalf("peers = %+v, want the version from agentWindow.status", peers)
		}
	})

	t.Run("扩展比 CLI 旧时提示更新扩展", func(t *testing.T) {
		got := checkVersions("4.35.53", []doctorPeer{{ID: "zen-01", ExtensionVersion: "4.35.49"}})
		if got.Status != doctorWarn || got.Fix != fixUpgradeExt {
			t.Fatalf("versions = %+v, want warn with the extension fix", got)
		}
	})

	t.Run("版本一致时不给修复建议", func(t *testing.T) {
		got := checkVersions("4.35.53", []doctorPeer{{ID: "zen-01", ExtensionVersion: "4.35.53"}})
		if got.Status != doctorOK || got.Fix != "" || got.Detail != "cli 4.35.53, extension 4.35.53 (zen-01)" {
			t.Fatalf("versions = %+v, want ok without a fix", got)
		}
	})

	t.Run("扩展未报告版本时标为未知", func(t *testing.T) {
		got := checkVersions("4.35.53", []doctorPeer{{ID: "zen-01"}})
		if got.Status != doctorWarn || !strings.Contains(got.Detail, "extension unknown (zen-01)") || got.Fix != fixNoVersion {
			t.Fatalf("versions = %+v, want warn with an unknown extension version", got)
		}
	})
}

func TestDoctorUserScripts(t *testing.T) {
	run := func(t *testing.T, data string) []doctorCheck {
		startPageCommandDaemon(t, map[string]json.RawMessage{
			"script.status": json.RawMessage(`{"cmd":"script.status","data":` + data + `}`),
		})
		return runDoctor(doctorEnv{
			findShim:     func() (string, error) { return "", os.ErrNotExist },
			manifestDirs: layoutDirs(t.TempDir(), "linux"),
			socketPath:   protocol.SocketPath(),
			connect:      connectPeers,
		})
	}
	find := func(checks []doctorCheck) *doctorCheck {
		for i := range checks {
			if checks[i].Name == "user scripts" {
				return &checks[i]
			}
		}
		return nil
	}

	t.Run("浏览器未允许用户脚本时给出警告和修复方法", func(t *testing.T) {
		got := find(run(t, `{"userScriptsApi":false,"extensionVersion":"4.35.53"}`))
		if got == nil || got.Status != doctorWarn || !strings.Contains(got.Detail, "zen-01") ||
			!strings.Contains(got.Fix, "Allow User Scripts") {
			t.Fatalf("user scripts = %+v, want a warning naming zen-01", got)
		}
	})

	t.Run("已允许时通过", func(t *testing.T) {
		got := find(run(t, `{"userScriptsApi":true,"extensionVersion":"4.35.53"}`))
		if got == nil || got.Status != doctorOK || got.Fix != "" {
			t.Fatalf("user scripts = %+v, want ok", got)
		}
	})

	t.Run("扩展未报告时不检查", func(t *testing.T) {
		if got := find(run(t, `{"extensionVersion":"4.35.53"}`)); got != nil {
			t.Fatalf("user scripts = %+v, want no check", got)
		}
	})
}
