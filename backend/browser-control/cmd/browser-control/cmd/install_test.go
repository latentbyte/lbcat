package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"testing"
)

// the developer's own XDG_CONFIG_HOME would point install and doctor at real browser profiles
func TestMain(m *testing.M) {
	_ = os.Unsetenv("XDG_CONFIG_HOME")
	os.Exit(m.Run())
}

func TestExtractUserDataDir(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		line string
		want string
	}{
		{
			name: "equals syntax",
			line: `/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/Volumes/joda/apps/hzare/chromium --remote-debugging-port=9222`,
			want: `/Volumes/joda/apps/hzare/chromium`,
		},
		{
			name: "equals syntax with unquoted spaces",
			line: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/Application Support/Google/Chrome --no-startup-window`,
			want: `/Users/test/Application Support/Google/Chrome`,
		},
		{
			name: "space separated quoted syntax",
			line: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir "/Users/test/Chrome Profile"`,
			want: `/Users/test/Chrome Profile`,
		},
		{
			name: "space separated single quoted syntax",
			line: `/usr/bin/chromium --user-data-dir '/tmp/chromium dev' --flag`,
			want: `/tmp/chromium dev`,
		},
		{
			name: "missing flag",
			line: `/Applications/Chromium.app/Contents/MacOS/Chromium --remote-debugging-port=9222`,
			want: ``,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := extractUserDataDir(tt.line); got != tt.want {
				t.Fatalf("extractUserDataDir() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestChromeProfileManifestDirsFromLines(t *testing.T) {
	t.Parallel()

	lines := []string{
		`/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/Volumes/joda/apps/hzare/chromium --remote-debugging-port=9222`,
		`/Applications/Chromium.app/Contents/Frameworks/Chromium Framework.framework/Versions/145.0.7632.159/Helpers/Chromium Helper (Renderer).app/Contents/MacOS/Chromium Helper (Renderer) --type=renderer --user-data-dir=/Volumes/joda/apps/hzare/chromium --remote-debugging-port=9222`,
		`/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir="/Volumes/joda/apps/hzare/chromium alt" --remote-debugging-port=9223`,
		`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/chrome`,
		`/usr/bin/ungoogled-chromium --user-data-dir='/srv/ungoogled profile'`,
	}

	want := []string{
		filepath.Clean(`/Volumes/joda/apps/hzare/chromium/NativeMessagingHosts`),
		filepath.Clean(`/Volumes/joda/apps/hzare/chromium alt/NativeMessagingHosts`),
		filepath.Clean(`/srv/ungoogled profile/NativeMessagingHosts`),
	}

	got := chromeProfileManifestDirsFromLines("chromium", 501, withUID(501, lines))
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

// withUID prefixes command lines the way `ps -axo uid=,command=` prints them
func withUID(uid int, lines []string) []string {
	out := make([]string, len(lines))
	for i, line := range lines {
		out[i] = fmt.Sprintf("%5d %s", uid, line)
	}
	return out
}

// another local user can start a process named like a browser with any --user-data-dir; install must not write there
func TestChromeProfileManifestDirsFromLinesSkipsOtherUsersAndRelativeDirs(t *testing.T) {
	t.Parallel()

	lines := []string{
		`  502 /usr/bin/google-chrome --user-data-dir=/tmp/x`,
		`  501 /usr/bin/google-chrome --user-data-dir=relative/profile`,
		`  501 /usr/bin/google-chrome --user-data-dir=~/chrome`,
		`  501 /usr/bin/google-chrome --user-data-dir=/home/me/chrome`,
		`    0 /usr/bin/google-chrome --user-data-dir=/root/chrome`,
		`garbage without a uid --user-data-dir=/tmp/y google-chrome`,
	}
	want := []string{filepath.Clean(`/home/me/chrome/NativeMessagingHosts`)}
	if got := chromeProfileManifestDirsFromLines("chrome", 501, lines); !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

func TestWriteManifestRefusesSymlinkTarget(t *testing.T) {
	t.Parallel()

	dir := filepath.Join(t.TempDir(), "NativeMessagingHosts")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	victim := filepath.Join(t.TempDir(), ".bashrc")
	if err := os.WriteFile(victim, []byte("keep me\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "com.latentbyte.browser_control.json")
	if err := os.Symlink(victim, target); err != nil {
		t.Fatal(err)
	}

	if err := writeManifest(target, []byte(`{"name":"x"}`)); err == nil {
		t.Fatal("writeManifest wrote through a symlink")
	}
	if data, _ := os.ReadFile(victim); string(data) != "keep me\n" {
		t.Fatalf("symlink target changed: %q", data)
	}
	if info, err := os.Lstat(target); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("symlink replaced: %v %v", info, err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("temp files left behind: %v", entries)
	}
}

func TestWriteManifestReplacesRegularFile(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	target := filepath.Join(dir, "com.latentbyte.browser_control.json")
	if err := os.WriteFile(target, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeManifest(target, []byte("new")); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
	info, err := os.Lstat(target)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0o644 {
		t.Fatalf("target = %v %v, want a 0644 regular file", info, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "new" {
		t.Fatalf("target = %q, want new", data)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("temp files left behind: %v", entries)
	}
}

func TestNormalizeExtensionID(t *testing.T) {
	t.Parallel()

	const id = "kahoajflpencacfboacdkmhldlehmbpa"
	for _, in := range []string{"", id, "chrome-extension://" + id, "chrome-extension://" + id + "/", " " + id + " "} {
		want := id
		if in == "" {
			want = ""
		}
		got, err := normalizeExtensionID(in)
		if err != nil || got != want {
			t.Errorf("normalizeExtensionID(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		"explicitid",
		"KAHOAJFLPENCACFBOACDKMHLDLEHMBPA",
		"kahoajflpencacfboacdkmhldlehmbpq",
		id + "a",
		"chrome-extension://" + id + "/x",
		"chrome-extension://short/",
		"lbcat@latentbyte.com",
	} {
		if got, err := normalizeExtensionID(in); err == nil {
			t.Errorf("normalizeExtensionID(%q) = %q, want an error", in, got)
		}
	}
}

func TestInstallRejectsBadExtensionID(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	if err := installCmd.Flags().Set("extension-id", "not-an-id"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = installCmd.Flags().Set("extension-id", "") })
	err := installCmd.RunE(installCmd, nil)
	if err == nil || !strings.Contains(err.Error(), "--extension-id") {
		t.Fatalf("install error = %v, want a --extension-id error", err)
	}
}

func TestChromeProfileManifestDirsFromLinesIgnoresOtherBrowsers(t *testing.T) {
	t.Parallel()

	lines := []string{
		`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/chrome`,
		`/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/Users/test/chromium`,
	}

	want := []string{
		filepath.Clean(`/Users/test/chrome/NativeMessagingHosts`),
	}

	got := chromeProfileManifestDirsFromLines("chrome", 501, withUID(501, lines))
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

func TestChromeProfileManifestDirsFromLinesComet(t *testing.T) {
	t.Parallel()

	lines := []string{
		`/Applications/Comet.app/Contents/MacOS/Comet --user-data-dir=/Users/test/comet`,
		`/Applications/Comet.app/Contents/Frameworks/Comet Framework.framework/Versions/147.0.7727.1858/Helpers/Comet Helper.app/Contents/MacOS/Comet Helper --type=gpu-process --user-data-dir=/Users/test/comet`,
		`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/chrome`,
	}

	want := []string{
		filepath.Clean(`/Users/test/comet/NativeMessagingHosts`),
	}

	got := chromeProfileManifestDirsFromLines("comet", 501, withUID(501, lines))
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

func TestChromeProfileManifestDirsFromLinesArdia(t *testing.T) {
	t.Parallel()

	lines := []string{
		`/Applications/Ardia.app/Contents/MacOS/Ardia --user-data-dir=/Users/test/Ardia/Chromium`,
		`/Applications/Ardia.app/Contents/Frameworks/Ardia Framework.framework/Versions/159.0.8154.112/Helpers/Ardia Helper.app/Contents/MacOS/Ardia Helper --type=gpu-process --user-data-dir=/Users/test/Ardia/Chromium`,
		`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/chrome`,
	}

	want := []string{
		filepath.Clean(`/Users/test/Ardia/Chromium/NativeMessagingHosts`),
	}

	got := chromeProfileManifestDirsFromLines("ardia", 501, withUID(501, lines))
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

func TestChromeProfileManifestDirsFromLinesArc(t *testing.T) {
	t.Parallel()

	lines := []string{
		`/Applications/Arc.app/Contents/MacOS/Arc --user-data-dir=/Users/test/Arc/User Data --no-startup-window`,
		`/Applications/Arc.app/Contents/Frameworks/Arc Framework.framework/Versions/159.0.8154.112/Helpers/Arc Helper.app/Contents/MacOS/Arc Helper --type=gpu-process --user-data-dir=/Users/test/Arc/User Data --process-start-time=1`,
		`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/test/chrome`,
	}

	want := []string{
		filepath.Clean(`/Users/test/Arc/User Data/NativeMessagingHosts`),
	}

	got := chromeProfileManifestDirsFromLines("arc", 501, withUID(501, lines))
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("chromeProfileManifestDirsFromLines() = %#v, want %#v", got, want)
	}
}

func TestArcDefaultManifestDirs(t *testing.T) {
	t.Parallel()

	home := t.TempDir()
	profile := filepath.Join(home, "Library/Application Support/Arc/User Data")
	if err := os.MkdirAll(profile, 0o755); err != nil {
		t.Fatal(err)
	}

	got := defaultManifestDirs(home, "darwin", browserRegistry["arc"])
	want := []string{filepath.Join(profile, "NativeMessagingHosts")}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("defaultManifestDirs(darwin, arc) = %#v, want %#v", got, want)
	}
}

func TestArdiaDefaultManifestDirs(t *testing.T) {
	t.Parallel()

	home := t.TempDir()
	profile := filepath.Join(home, "Library/Application Support/com.ardia.browser/Chromium")
	if err := os.MkdirAll(profile, 0o755); err != nil {
		t.Fatal(err)
	}

	got := defaultManifestDirs(home, "darwin", browserRegistry["ardia"])
	want := []string{filepath.Join(profile, "NativeMessagingHosts")}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("defaultManifestDirs(darwin, ardia) = %#v, want %#v", got, want)
	}
}

func TestFindDevChromeIDsInPreferences(t *testing.T) {
	t.Parallel()

	tmpDir := t.TempDir()
	distPath := filepath.Join(tmpDir, "dist")
	distExtPath := filepath.Join(distPath, "ext")
	if err := os.MkdirAll(distExtPath, 0o755); err != nil {
		t.Fatalf("MkdirAll(dist/ext) failed: %v", err)
	}

	prefsPath := filepath.Join(tmpDir, "Secure Preferences")
	prefs := `{
  "extensions": {
    "settings": {
      "jpdgdnbodkkeokfekmmabgecbgnjhgkj": {
        "location": 4,
        "path": "` + filepath.ToSlash(distPath) + `"
      },
      "ngcphajdpkmefkapppmmmlghdpgcfoan": {
        "location": 4,
        "path": "` + filepath.ToSlash(distExtPath) + `"
      },
      "otherdevextid": {
        "location": 4,
        "path": "/tmp/somewhere-else"
      },
      "storeextid": {
        "location": 1,
        "path": "` + filepath.ToSlash(distPath) + `"
      }
    }
  }
}`
	if err := os.WriteFile(prefsPath, []byte(prefs), 0o644); err != nil {
		t.Fatalf("WriteFile(Secure Preferences) failed: %v", err)
	}

	got, err := findDevChromeIDsInPreferences(prefsPath, []string{distPath, distExtPath})
	if err != nil {
		t.Fatalf("findDevChromeIDsInPreferences() error = %v", err)
	}

	sort.Strings(got)
	want := []string{"jpdgdnbodkkeokfekmmabgecbgnjhgkj", "ngcphajdpkmefkapppmmmlghdpgcfoan"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("findDevChromeIDsInPreferences() = %#v, want %#v", got, want)
	}
}

func TestBuildChromeOriginsOnlyTrustsLBcatIDs(t *testing.T) {
	t.Parallel()

	reg := extensions[0]
	store := []string{"chrome-extension://kahoajflpencacfboacdkmhldlehmbpa/"}
	for _, browser := range []string{"chrome", "brave", "comet", "edge"} {
		if got := buildChromeOrigins("", false, browser, nil, reg); !reflect.DeepEqual(got, store) {
			t.Fatalf("%s: buildChromeOrigins() = %#v, want the LBcat store ID %#v", browser, got, store)
		}
	}

	const explicit, dev = "abcdefghijklmnopabcdefghijklmnop", "ponmlkjihgfedcbaponmlkjihgfedcba"
	got := buildChromeOrigins(explicit, true, "chrome", []string{dev, explicit}, reg)
	want := []string{"chrome-extension://kahoajflpencacfboacdkmhldlehmbpa/", "chrome-extension://" + explicit + "/", "chrome-extension://" + dev + "/"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("buildChromeOrigins() = %#v, want %#v", got, want)
	}
}

func TestBuildManifestDataSkipsChromeWithoutOrigins(t *testing.T) {
	t.Parallel()

	noChrome := extensionRegistry{hostName: extensions[0].hostName, knownIDs: map[string]string{"firefox": "lbcat@latentbyte.com"}}
	_, err := buildManifestData(browserRegistry["chrome"], "chrome", "/bin/lbcat-shim", "", false, "", nil, noChrome)
	if !errors.Is(err, errNoChromeOrigins) {
		t.Fatalf("buildManifestData() error = %v, want errNoChromeOrigins", err)
	}

	reg := extensions[0]
	data, err := buildManifestData(browserRegistry["zen"], "zen", "/bin/lbcat-shim", "", false, "", nil, reg)
	if err != nil {
		t.Fatalf("buildManifestData(zen) error = %v", err)
	}
	var m firefoxManifest
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("Unmarshal(zen manifest) failed: %v", err)
	}
	if !reflect.DeepEqual(m.AllowedExtensions, []string{"lbcat@latentbyte.com"}) {
		t.Fatalf("zen allowed_extensions = %#v", m.AllowedExtensions)
	}
}

// install is the first CLI step after brew; both outcomes name the next step instead of a bare summary
func TestInstallNamesNextStep(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("manifest dirs below are the Linux layout")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	shim := filepath.Join(home, ".local", "bin", "lbcat-shim")
	if err := os.MkdirAll(filepath.Dir(shim), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(shim, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	installCmd.SetOut(&out)
	t.Cleanup(func() { installCmd.SetOut(nil) })

	t.Run("没有浏览器配置时报错并说明下一步", func(t *testing.T) {
		err := installCmd.RunE(installCmd, nil)
		if err == nil {
			t.Fatal("install succeeded with no browser profile")
		}
		for _, want := range []string{"chrome", "firefox", "`browser-control install`"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("error %q missing %s", err, want)
			}
		}
	})

	t.Run("找到浏览器但写不进清单时不误报缺少浏览器", func(t *testing.T) {
		hosts := filepath.Join(home, ".config", "google-chrome", "NativeMessagingHosts")
		if err := os.MkdirAll(filepath.Dir(hosts), 0o755); err != nil {
			t.Fatal(err)
		}
		// a file where the hosts directory belongs makes the manifest write fail
		if err := os.WriteFile(hosts, nil, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Remove(hosts) })
		err := installCmd.RunE(installCmd, nil)
		if err == nil {
			t.Fatal("install succeeded without writing a manifest")
		}
		if strings.Contains(err.Error(), "no supported browser profile") || !strings.Contains(err.Error(), "warnings above") {
			t.Fatalf("error = %q, want a pointer to the write warnings", err)
		}
	})

	t.Run("安装成功后提示重启浏览器并运行 doctor", func(t *testing.T) {
		out.Reset()
		if err := os.MkdirAll(filepath.Join(home, ".config", "google-chrome"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := installCmd.RunE(installCmd, nil); err != nil {
			t.Fatalf("install: %v", err)
		}
		for _, want := range []string{"1 manifest(s) installed", "restart", "`browser-control doctor`"} {
			if !strings.Contains(out.String(), want) {
				t.Errorf("output %q missing %s", out.String(), want)
			}
		}
	})
}

// Linux users get the same store-ID manifests as macOS, in the XDG and ~/.mozilla host dirs
func TestInstallManifestsLinuxLayout(t *testing.T) {
	const chromeOrigin = "chrome-extension://kahoajflpencacfboacdkmhldlehmbpa/"
	const firefoxID = "lbcat@latentbyte.com"
	home := t.TempDir()
	for _, profile := range []string{".config/google-chrome", ".config/chromium", ".config/ardia", ".mozilla"} {
		if err := os.MkdirAll(filepath.Join(home, profile), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]string{
		"chrome":   filepath.Join(home, ".config/google-chrome/NativeMessagingHosts"),
		"chromium": filepath.Join(home, ".config/chromium/NativeMessagingHosts"),
		"ardia":    filepath.Join(home, ".config/ardia/NativeMessagingHosts"),
		"firefox":  filepath.Join(home, ".mozilla/native-messaging-hosts"),
	}

	t.Run("goos=linux 时只选中已有配置目录的浏览器", func(t *testing.T) {
		for browser, info := range browserRegistry {
			got := defaultManifestDirs(home, "linux", info)
			if dir, ok := want[browser]; ok {
				if !reflect.DeepEqual(got, []string{dir}) {
					t.Errorf("%s dirs = %v, want [%s]", browser, got, dir)
				}
			} else if len(got) != 0 {
				t.Errorf("%s dirs = %v, want none without a profile", browser, got)
			}
		}
	})

	t.Run("在 Linux 上安装后清单写入 Linux 路径并信任商店扩展 ID", func(t *testing.T) {
		if runtime.GOOS != "linux" {
			t.Skip("install reads the host OS layout")
		}
		t.Setenv("HOME", home)
		shim := filepath.Join(home, ".local", "bin", "lbcat-shim")
		if err := os.MkdirAll(filepath.Dir(shim), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(shim, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		installCmd.SetOut(&out)
		t.Cleanup(func() { installCmd.SetOut(nil) })
		if err := installCmd.RunE(installCmd, nil); err != nil {
			t.Fatalf("install: %v", err)
		}
		if !strings.Contains(out.String(), "4 manifest(s) installed") {
			t.Fatalf("output = %q, want 4 manifests", out.String())
		}
		for browser, dir := range want {
			data, err := os.ReadFile(filepath.Join(dir, extensions[0].hostName+".json"))
			if err != nil {
				t.Fatalf("%s manifest: %v", browser, err)
			}
			var m struct {
				Name              string   `json:"name"`
				Path              string   `json:"path"`
				Type              string   `json:"type"`
				AllowedOrigins    []string `json:"allowed_origins"`
				AllowedExtensions []string `json:"allowed_extensions"`
			}
			if err := json.Unmarshal(data, &m); err != nil {
				t.Fatalf("%s manifest: %v", browser, err)
			}
			if m.Name != extensions[0].hostName || m.Path != shim || m.Type != "stdio" {
				t.Errorf("%s manifest = %+v", browser, m)
			}
			if browser == "firefox" {
				if !reflect.DeepEqual(m.AllowedExtensions, []string{firefoxID}) || m.AllowedOrigins != nil {
					t.Errorf("firefox manifest ids = %v / %v", m.AllowedExtensions, m.AllowedOrigins)
				}
			} else if !reflect.DeepEqual(m.AllowedOrigins, []string{chromeOrigin}) || m.AllowedExtensions != nil {
				t.Errorf("%s manifest origins = %v / %v", browser, m.AllowedOrigins, m.AllowedExtensions)
			}
		}
	})
}

// where each browser keeps its profile and where it reads hosts are separate questions on Linux: every Firefox
// fork reads ~/.mozilla, and new versions keep profiles under $XDG_CONFIG_HOME
func TestFirefoxFamilyLinuxManifestDirs(t *testing.T) {
	const shared = ".mozilla/native-messaging-hosts"
	tests := []struct {
		name, browser, profile string
		want                   []string
	}{
		{"Firefox 旧配置目录", "firefox", ".mozilla/firefox", []string{shared}},
		{"Firefox XDG 配置目录", "firefox", ".config/mozilla/firefox", []string{shared}},
		{"Zen 旧配置目录", "zen", ".zen", []string{shared}},
		{"Zen XDG 配置目录", "zen", ".config/zen", []string{shared}},
		{"Floorp 旧配置目录", "floorp", ".floorp", []string{shared}},
		{"Floorp XDG 配置目录", "floorp", ".config/floorp", []string{shared}},
		{"LibreWolf 旧配置目录保持原路径", "librewolf", ".librewolf", []string{".librewolf/native-messaging-hosts"}},
		{"LibreWolf XDG 配置目录", "librewolf", ".config/librewolf", []string{shared}},
		{"Waterfox 保持原路径", "waterfox", ".waterfox", []string{".waterfox/native-messaging-hosts"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			home := t.TempDir()
			if err := os.MkdirAll(filepath.Join(home, tt.profile), 0o700); err != nil {
				t.Fatal(err)
			}
			var want []string
			for _, dir := range tt.want {
				want = append(want, filepath.Join(home, dir))
			}
			if got := defaultManifestDirs(home, "linux", browserRegistry[tt.browser]); !reflect.DeepEqual(got, want) {
				t.Fatalf("dirs = %v, want %v", got, want)
			}
		})
	}
}

func TestLinuxManifestDirsHonorXDGConfigHome(t *testing.T) {
	home, config := t.TempDir(), t.TempDir()
	for _, dir := range []string{filepath.Join(config, "zen"), filepath.Join(config, "google-chrome"), filepath.Join(home, ".config/chromium")} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]string{
		"zen":      filepath.Join(home, ".mozilla/native-messaging-hosts"),
		"chrome":   filepath.Join(config, "google-chrome/NativeMessagingHosts"),
		"chromium": filepath.Join(home, ".config/chromium/NativeMessagingHosts"),
	}

	t.Setenv("XDG_CONFIG_HOME", config)
	for browser, dir := range want {
		if got := defaultManifestDirs(home, "linux", browserRegistry[browser]); !reflect.DeepEqual(got, []string{dir}) {
			t.Errorf("%s dirs = %v, want [%s]", browser, got, dir)
		}
	}
	// macOS browsers do not read it
	for _, browser := range []string{"zen", "chrome"} {
		if got := defaultManifestDirs(home, "darwin", browserRegistry[browser]); len(got) != 0 {
			t.Errorf("%s darwin dirs = %v, want none", browser, got)
		}
	}
	// the XDG spec says to ignore a relative value
	t.Setenv("XDG_CONFIG_HOME", "relative")
	if got := defaultManifestDirs(home, "linux", browserRegistry["zen"]); len(got) != 0 {
		t.Errorf("zen dirs with a relative XDG_CONFIG_HOME = %v, want none", got)
	}
}

func TestZenLinuxInstallAndUninstall(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("install reads the host OS layout")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	writeDoctorFile(t, filepath.Join(home, ".local/bin/lbcat-shim"), []byte("#!/bin/sh\n"), 0o755)
	// older versions wrote here, where Zen never looks
	unread := filepath.Join(home, ".zen/native-messaging-hosts", extensions[0].hostName+".json")
	writeDoctorFile(t, unread, []byte("{}"), 0o644)
	var out bytes.Buffer
	installCmd.SetOut(&out)
	t.Cleanup(func() { installCmd.SetOut(nil) })

	if err := installCmd.RunE(installCmd, nil); err != nil {
		t.Fatalf("install: %v", err)
	}
	manifest := filepath.Join(home, ".mozilla/native-messaging-hosts", extensions[0].hostName+".json")
	if _, problem, found := inspectManifest(manifest, "firefox"); !found || problem != "" {
		t.Fatalf("manifest found=%v problem=%q", found, problem)
	}

	if err := uninstallCmd.RunE(uninstallCmd, nil); err != nil {
		t.Fatalf("uninstall: %v", err)
	}
	for _, path := range []string{manifest, unread} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Errorf("%s left behind (stat err %v)", path, err)
		}
	}
}

// brewLayout installs an executable shim as Homebrew does: a versioned Cellar directory plus stable links
func brewLayout(t *testing.T, prefix, version string) {
	t.Helper()
	writeDoctorFile(t, filepath.Join(prefix, "Cellar/lbcat", version, "bin/lbcat-shim"), []byte("#!/bin/sh\n"), 0o755)
	for link, target := range map[string]string{
		filepath.Join(prefix, "bin/lbcat-shim"): filepath.Join("../Cellar/lbcat", version, "bin/lbcat-shim"),
		filepath.Join(prefix, "opt/lbcat"):      filepath.Join("../Cellar/lbcat", version),
	} {
		if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
			t.Fatal(err)
		}
		_ = os.Remove(link)
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
}

// Linux resolves os.Executable() into the Cellar, and `brew upgrade` deletes that version's directory
func TestStableShimPath(t *testing.T) {
	prefix := t.TempDir()
	brewLayout(t, prefix, "1.0.0")
	cellar := filepath.Join(prefix, "Cellar/lbcat/1.0.0/bin/lbcat-shim")

	if got, want := stableShimPath(cellar), filepath.Join(prefix, "bin/lbcat-shim"); got != want {
		t.Errorf("linked keg = %q, want %q", got, want)
	}
	// `brew unlink` removes the bin link and keeps opt
	if err := os.Remove(filepath.Join(prefix, "bin/lbcat-shim")); err != nil {
		t.Fatal(err)
	}
	if got, want := stableShimPath(cellar), filepath.Join(prefix, "opt/lbcat/bin/lbcat-shim"); got != want {
		t.Errorf("unlinked keg = %q, want %q", got, want)
	}
	if err := os.Remove(filepath.Join(prefix, "opt/lbcat")); err != nil {
		t.Fatal(err)
	}
	if got := stableShimPath(cellar); got != cellar {
		t.Errorf("no links = %q, want the path unchanged", got)
	}
	plain := filepath.Join(t.TempDir(), ".local/bin/lbcat-shim")
	if got := stableShimPath(plain); got != plain {
		t.Errorf("plain install = %q, want the path unchanged", got)
	}
}

// --extension-id only takes a Chromium ID, which has no place in Firefox's allowed_extensions
func TestFirefoxManifestIgnoresChromiumExtensionID(t *testing.T) {
	t.Parallel()

	chromiumID := strings.Repeat("a", 32)
	data, err := buildManifestData(browserInfo{manifestStyle: "firefox"}, "firefox", "/shim", chromiumID, false, "", nil, extensions[0])
	if err != nil {
		t.Fatal(err)
	}
	var m firefoxManifest
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	for _, id := range m.AllowedExtensions {
		if id == chromiumID {
			t.Fatalf("allowed_extensions = %v, want no Chromium ID", m.AllowedExtensions)
		}
	}
}
