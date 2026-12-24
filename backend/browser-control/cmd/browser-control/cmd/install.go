package cmd

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/spf13/cobra"
)

// browserInfo holds the manifest directory paths and manifest style for a browser.
type browserInfo struct {
	dirs          map[string][]string // OS -> candidate relative paths from $HOME, each inside a profile directory
	manifestStyle string              // "chrome" or "firefox"
	// Linux profile directories whose browser reads hosts from mozillaHostsDir instead of the profile
	linuxMozillaProfiles []string
	// Linux directories that older versions wrote to although the browser never reads them
	linuxUnreadDirs []string
}

// mozillaHostsDir is where every Firefox fork on Linux looks for hosts, wherever its profile lives. Waterfox and
// LibreWolf try their own dot directory first. Never create a fork's dot directory: Floorp takes an existing
// ~/.floorp for its old profile location and starts with an empty profile.
const mozillaHostsDir = ".mozilla/native-messaging-hosts"

// browserManifestDirs maps browser names to their native messaging host
// manifest directories per OS and their manifest style.
var browserRegistry = map[string]browserInfo{
	"chrome": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Google/Chrome/NativeMessagingHosts"},
			"linux":  {".config/google-chrome/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"brave": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"},
			"linux":  {".config/BraveSoftware/Brave-Browser/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"chromium": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Chromium/NativeMessagingHosts"},
			"linux":  {".config/chromium/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"comet": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Comet/NativeMessagingHosts"},
			"linux":  {".config/comet/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"arc": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Arc/User Data/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"ardia": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/com.ardia.browser/Chromium/NativeMessagingHosts"},
			"linux":  {".config/ardia/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"vivaldi": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Vivaldi/NativeMessagingHosts"},
			"linux":  {".config/vivaldi/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"edge": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Microsoft Edge/NativeMessagingHosts"},
			"linux":  {".config/microsoft-edge/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"opera": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts"},
			"linux":  {".config/opera/NativeMessagingHosts"},
		},
		manifestStyle: "chrome",
	},
	"firefox": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Mozilla/NativeMessagingHosts"},
			"linux":  {mozillaHostsDir},
		},
		manifestStyle:        "firefox",
		linuxMozillaProfiles: []string{".config/mozilla"},
	},
	"zen": {
		dirs: map[string][]string{
			"darwin": {
				"Library/Application Support/zen/NativeMessagingHosts",
				"Library/Application Support/Zen/NativeMessagingHosts",
			},
		},
		manifestStyle:        "firefox",
		linuxMozillaProfiles: []string{".zen", ".config/zen"},
		linuxUnreadDirs:      []string{".zen/native-messaging-hosts"},
	},
	"waterfox": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Waterfox/NativeMessagingHosts"},
			"linux":  {".waterfox/native-messaging-hosts"},
		},
		manifestStyle: "firefox",
	},
	"librewolf": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/LibreWolf/NativeMessagingHosts"},
			"linux":  {".librewolf/native-messaging-hosts"},
		},
		manifestStyle:        "firefox",
		linuxMozillaProfiles: []string{".config/librewolf"},
	},
	"floorp": {
		dirs: map[string][]string{
			"darwin": {"Library/Application Support/Floorp/NativeMessagingHosts"},
		},
		manifestStyle:        "firefox",
		linuxMozillaProfiles: []string{".floorp", ".config/floorp"},
		linuxUnreadDirs:      []string{".floorp/native-messaging-hosts"},
	},
}

// errNoChromeOrigins means no LBcat extension ID is known for a Chromium browser, so a manifest would trust nothing
var errNoChromeOrigins = errors.New("no LBcat extension ID for this Chromium browser")

// extensionRegistry holds known published extension IDs per extension, keyed by manifest style.
type extensionRegistry struct {
	hostName    string            // native messaging host name
	description string            // human-readable description
	knownIDs    map[string]string // "chrome" or "firefox" -> published extension ID
}

var extensions = []extensionRegistry{
	{
		hostName:    protocol.HostName,
		description: "Browser Control bridge",
		knownIDs: map[string]string{
			"chrome":  "kahoajflpencacfboacdkmhldlehmbpa", // Chrome Web Store
			"firefox": "lbcat@latentbyte.com",
		},
	},
}

// extIDForBrowser returns the known extension ID for a given registry entry
// based on the browser's manifest style.
func extIDForBrowser(browser string, reg extensionRegistry) string {
	if id, ok := reg.knownIDs[browser]; ok {
		return id
	}
	info, ok := browserRegistry[browser]
	if !ok {
		return ""
	}
	// firefox forks use the same addon ID, chromium forks use the same chrome ID
	return reg.knownIDs[info.manifestStyle]
}

type chromeManifest struct {
	Name           string   `json:"name"`
	Description    string   `json:"description"`
	Path           string   `json:"path"`
	Type           string   `json:"type"`
	AllowedOrigins []string `json:"allowed_origins,omitempty"`
}

type firefoxManifest struct {
	Name              string   `json:"name"`
	Description       string   `json:"description"`
	Path              string   `json:"path"`
	Type              string   `json:"type"`
	AllowedExtensions []string `json:"allowed_extensions,omitempty"`
}

var installCmd = &cobra.Command{
	Use:   "install",
	Short: "Register native host manifests for detected browsers",
	Long: `Detects installed browsers and writes native messaging host manifests
that point to the lbcat-shim binary. This allows LBCat to communicate
with Browser Control via the shared daemon. On macOS it also installs
~/Applications/LBcat Links.app, which opens lbcat:// tab links.

Chromium browsers trust LBcat's Chrome Web Store ID. For an unpacked build,
pass its ID with --extension-id, or --dev to read the IDs of profiles that
load dist/ from this checkout.`,
	RunE: func(cmd *cobra.Command, args []string) error {
		rawExtID, _ := cmd.Flags().GetString("extension-id")
		extID, err := normalizeExtensionID(rawExtID)
		if err != nil {
			return err
		}

		shimPath, err := findShimBinary()
		if err != nil {
			return err
		}

		home, err := os.UserHomeDir()
		if err != nil {
			return fmt.Errorf("cannot determine home directory: %w", err)
		}

		devMode, _ := cmd.Flags().GetBool("dev")

		// in dev mode, try to read local extension IDs for unpacked builds
		devFirefoxID := ""
		var devChromeIDs []string
		if devMode {
			devFirefoxID = readDevFirefoxID()
			devChromeIDs, _ = readDevChromeIDs(home)
		}

		installed, detected := 0, 0

		for browser, info := range browserRegistry {
			targets, err := manifestTargetDirs(home, browser, info)
			if err != nil {
				fmt.Fprintf(os.Stderr, "warning: cannot inspect %s targets: %v\n", browser, err)
			}
			if len(targets) == 0 {
				continue
			}
			detected++

			for _, reg := range extensions {
				data, err := buildManifestData(info, browser, shimPath, extID, devMode, devFirefoxID, devChromeIDs, reg)
				if errors.Is(err, errNoChromeOrigins) {
					fmt.Fprintf(os.Stderr, "skipped: %s [%s]: no LBcat extension ID, pass --extension-id <id> or --dev\n", browser, reg.hostName)
					continue
				}
				if err != nil {
					return err
				}

				for _, targetDir := range targets {
					if err := os.MkdirAll(targetDir, 0o755); err != nil {
						fmt.Fprintf(os.Stderr, "warning: cannot create %s: %v\n", targetDir, err)
						continue
					}

					manifestFile := filepath.Join(targetDir, reg.hostName+".json")
					if err := writeManifest(manifestFile, data); err != nil {
						fmt.Fprintf(os.Stderr, "warning: cannot write %s: %v\n", manifestFile, err)
						continue
					}

					fmt.Printf("installed: %s [%s] -> %s\n", browser, reg.hostName, manifestFile)
					installed++
				}
			}
		}

		if runtime.GOOS == "darwin" {
			if cliPath, err := os.Executable(); err != nil {
				fmt.Fprintf(os.Stderr, "warning: tab link handler not installed: %v\n", err)
			} else if app, err := installLinkHandler(home, cliPath); err != nil {
				fmt.Fprintf(os.Stderr, "warning: tab link handler not installed: %v\n", err)
			} else {
				fmt.Printf("installed: lbcat:// tab link handler -> %s\n", app)
			}
		}

		if installed == 0 && detected > 0 {
			return errors.New("no manifest installed; fix the warnings above, then run `browser-control install` again")
		}
		if installed == 0 {
			return fmt.Errorf("no supported browser profile found (looked for %s); start your browser once so its profile exists, "+
				"then run `browser-control install` again", strings.Join(slices.Sorted(maps.Keys(browserRegistry)), ", "))
		}
		out := cmd.OutOrStdout()
		fmt.Fprintf(out, "\n%d manifest(s) installed, shim: %s\n", installed, shimPath)
		if devMode {
			fmt.Fprintln(out, "dev mode: accepting any extension ID for Chrome/Brave")
			if len(devChromeIDs) > 0 {
				fmt.Fprintf(out, "dev mode: chrome-family extension IDs from profiles: %s\n", strings.Join(devChromeIDs, ", "))
			}
			if devFirefoxID != "" {
				fmt.Fprintf(out, "dev mode: firefox addon ID from dist/: %s\n", devFirefoxID)
			}
		}
		// browsers read native host manifests at startup, so a running browser cannot reach the shim yet
		fmt.Fprintln(out, "next: restart your browser so it loads the host, then run `browser-control doctor`")
		return nil
	},
}

var chromeExtensionIDPattern = regexp.MustCompile(`^[a-p]{32}$`)

// normalizeExtensionID accepts a Chromium extension ID or its chrome-extension:// origin, with or without the
// trailing slash, and returns the bare ID; anything else would give Chrome an allowed_origins entry it rejects
func normalizeExtensionID(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	id := strings.TrimSuffix(strings.TrimPrefix(value, "chrome-extension://"), "/")
	if !chromeExtensionIDPattern.MatchString(id) {
		return "", fmt.Errorf("--extension-id %q is not a Chromium extension ID (32 letters a-p, as chrome://extensions shows it) "+
			"or a chrome-extension://<id>/ origin", value)
	}
	return id, nil
}

// validChromeOrigin reports whether origin is exactly chrome-extension://<id>/, the only form Chrome accepts
func validChromeOrigin(origin string) bool {
	id, ok := strings.CutPrefix(origin, "chrome-extension://")
	if !ok {
		return false
	}
	id, ok = strings.CutSuffix(id, "/")
	return ok && chromeExtensionIDPattern.MatchString(id)
}

// writeManifest replaces path with data without following a symlink at path: it refuses a non-regular target,
// then writes a temp file in the same directory and renames it over the target
func writeManifest(path string, data []byte) error {
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return fmt.Errorf("refusing to replace %s: not a regular file", path)
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// buildChromeOrigins returns the allowed_origins list for a Chrome manifest: the
// published ID when one exists, the explicit --extension-id, and in dev mode the
// unpacked IDs found in browser profiles. Chrome has no wildcard origins.
func buildChromeOrigins(extID string, devMode bool, browser string, devChromeIDs []string, reg extensionRegistry) []string {
	var origins []string

	storeID := extIDForBrowser(browser, reg)
	if storeID != "" {
		origins = append(origins, "chrome-extension://"+storeID+"/")
	}

	// explicit override, already normalized to a bare ID
	if extID != "" && extID != storeID {
		origins = append(origins, "chrome-extension://"+extID+"/")
	}

	if devMode {
		for _, devID := range devChromeIDs {
			if devID == "" || devID == storeID || devID == extID {
				continue
			}
			origins = append(origins, "chrome-extension://"+devID+"/")
		}
	}

	return uniqStrings(origins)
}

func buildManifestData(info browserInfo, browser, shimPath, extID string, devMode bool, devFirefoxID string, devChromeIDs []string, reg extensionRegistry) ([]byte, error) {
	if info.manifestStyle == "firefox" {
		ids := buildFirefoxIDs(devFirefoxID, browser, reg)
		m := firefoxManifest{
			Name:              reg.hostName,
			Description:       reg.description,
			Path:              shimPath,
			Type:              "stdio",
			AllowedExtensions: ids,
		}
		return json.MarshalIndent(m, "", "  ")
	}

	origins := buildChromeOrigins(extID, devMode, browser, devChromeIDs, reg)
	if len(origins) == 0 {
		return nil, errNoChromeOrigins
	}
	m := chromeManifest{
		Name:           reg.hostName,
		Description:    reg.description,
		Path:           shimPath,
		Type:           "stdio",
		AllowedOrigins: origins,
	}
	return json.MarshalIndent(m, "", "  ")
}

// buildFirefoxIDs returns the allowed_extensions list for a Firefox manifest; --extension-id is a Chromium ID,
// so it plays no part here
func buildFirefoxIDs(devFirefoxID, browser string, reg extensionRegistry) []string {
	var ids []string

	storeID := extIDForBrowser(browser, reg)
	if storeID != "" {
		ids = append(ids, storeID)
	}

	if devFirefoxID != "" && devFirefoxID != storeID {
		ids = append(ids, devFirefoxID)
	}

	return ids
}

// readDevFirefoxID tries to read the Firefox extension ID from dist/manifest.json.
// This handles dev/unpacked builds where the ID is set in
// browser_specific_settings.gecko.id.
func readDevFirefoxID() string {
	// look for dist/manifest.json relative to common locations
	candidates := []string{
		"dist/manifest.json",
		"../../dist/manifest.json", // from backend/browser-control/
		"dist/ext/chrome/manifest.json",
		"dist/ext/firefox/manifest.json",
		"../../dist/ext/chrome/manifest.json", // from backend/browser-control/
		"../../dist/ext/firefox/manifest.json",
	}

	for _, path := range candidates {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var manifest struct {
			BrowserSpecificSettings struct {
				Gecko struct {
					ID string `json:"id"`
				} `json:"gecko"`
			} `json:"browser_specific_settings"`
		}
		if err := json.Unmarshal(data, &manifest); err == nil {
			if id := manifest.BrowserSpecificSettings.Gecko.ID; id != "" {
				return id
			}
		}
	}
	return ""
}

func readDevChromeIDs(home string) ([]string, error) {
	distPaths, err := devDistPaths()
	if err != nil {
		return nil, err
	}
	if len(distPaths) == 0 {
		return nil, nil
	}

	var ids []string
	for browser, info := range browserRegistry {
		if info.manifestStyle != "chrome" {
			continue
		}
		targets, err := manifestTargetDirs(home, browser, info)
		if err != nil {
			continue
		}
		for _, targetDir := range targets {
			userDataDir := filepath.Dir(targetDir)
			foundIDs, err := findDevChromeIDsInUserDataDir(userDataDir, distPaths)
			if err != nil {
				continue
			}
			ids = append(ids, foundIDs...)
		}
	}
	return uniqStrings(ids), nil
}

func devDistPaths() ([]string, error) {
	candidates := []string{
		"dist",
		"dist/ext/chrome",
		"dist/ext/firefox",
		"../../dist",
		"../../dist/ext/chrome",
		"../../dist/ext/firefox",
	}
	var paths []string
	for _, candidate := range candidates {
		absPath, err := filepath.Abs(candidate)
		if err != nil {
			return nil, err
		}
		if _, err := os.Stat(absPath); err == nil {
			paths = append(paths, absPath)
		}
	}
	return uniqPaths(paths), nil
}

func findDevChromeIDsInUserDataDir(userDataDir string, distPaths []string) ([]string, error) {
	entries, err := os.ReadDir(userDataDir)
	if err != nil {
		return nil, err
	}

	var ids []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		prefPath := filepath.Join(userDataDir, entry.Name(), "Secure Preferences")
		foundIDs, err := findDevChromeIDsInPreferences(prefPath, distPaths)
		if err != nil {
			continue
		}
		ids = append(ids, foundIDs...)
	}
	return uniqStrings(ids), nil
}

func findDevChromeIDsInPreferences(prefPath string, distPaths []string) ([]string, error) {
	data, err := os.ReadFile(prefPath)
	if err != nil {
		return nil, err
	}

	var prefs struct {
		Extensions struct {
			Settings map[string]struct {
				Location int    `json:"location"`
				Path     string `json:"path"`
			} `json:"settings"`
		} `json:"extensions"`
	}
	if err := json.Unmarshal(data, &prefs); err != nil {
		return nil, err
	}

	var ids []string
	for id, settings := range prefs.Extensions.Settings {
		if settings.Location != 4 || settings.Path == "" {
			continue
		}
		cleanPath := filepath.Clean(settings.Path)
		if slices.Contains(distPaths, cleanPath) {
			ids = append(ids, id)
		}
	}
	return uniqStrings(ids), nil
}

func manifestTargetDirs(home, browser string, info browserInfo) ([]string, error) {
	dirs := defaultManifestDirs(home, runtime.GOOS, info)

	if info.manifestStyle != "chrome" {
		return uniqPaths(dirs), nil
	}

	customDirs, err := detectChromeProfileManifestDirs(browser)
	if err != nil {
		return uniqPaths(dirs), err
	}
	dirs = append(dirs, customDirs...)
	return uniqPaths(dirs), nil
}

// defaultManifestDirs returns the browser's standard manifest directories on goos whose profile directory exists.
func defaultManifestDirs(home, goos string, info browserInfo) []string {
	var dirs []string
	for _, relDir := range info.dirs[goos] {
		for _, dir := range homePaths(home, goos, relDir) {
			if _, err := os.Stat(filepath.Dir(dir)); err == nil {
				dirs = append(dirs, dir)
			}
		}
	}
	if goos != "linux" {
		return dirs
	}
	for _, relDir := range info.linuxMozillaProfiles {
		for _, profile := range homePaths(home, goos, relDir) {
			if _, err := os.Stat(profile); err == nil {
				dirs = append(dirs, filepath.Join(home, mozillaHostsDir))
			}
		}
	}
	return uniqPaths(dirs)
}

// homePaths resolves a path relative to $HOME. On Linux a .config/ path also resolves under $XDG_CONFIG_HOME; both
// count because a browser started from the desktop may not see the shell's value.
func homePaths(home, goos, relPath string) []string {
	paths := []string{filepath.Join(home, relPath)}
	if goos != "linux" {
		return paths
	}
	configHome := os.Getenv("XDG_CONFIG_HOME")
	if rest, ok := strings.CutPrefix(relPath, ".config/"); ok && filepath.IsAbs(configHome) {
		paths = append(paths, filepath.Join(configHome, rest))
	}
	return uniqPaths(paths)
}

func detectChromeProfileManifestDirs(browser string) ([]string, error) {
	cmd := exec.Command("ps", "-axo", "uid=,command=")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}

	var lines []string
	scanner := bufio.NewScanner(strings.NewReader(string(out)))
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return chromeProfileManifestDirsFromLines(browser, os.Getuid(), lines), nil
}

// chromeProfileManifestDirsFromLines reads `ps -axo uid=,command=` lines. Only the current user's processes and
// absolute --user-data-dir values count: another local user can start a process named like a browser with any
// profile dir, and a relative dir would resolve against the installer's cwd.
func chromeProfileManifestDirsFromLines(browser string, uid int, lines []string) []string {
	markers := browserProcessMarkers(browser)
	if len(markers) == 0 {
		return nil
	}

	var dirs []string
	for _, line := range lines {
		owner, command, ok := strings.Cut(strings.TrimSpace(line), " ")
		if !ok || owner != strconv.Itoa(uid) {
			continue
		}
		lowerLine := strings.ToLower(command)
		if !containsAny(lowerLine, markers) {
			continue
		}
		userDataDir := extractUserDataDir(command)
		if userDataDir == "" || !filepath.IsAbs(userDataDir) {
			continue
		}
		dirs = append(dirs, filepath.Join(userDataDir, "NativeMessagingHosts"))
	}
	return uniqPaths(dirs)
}

func browserProcessMarkers(browser string) []string {
	switch browser {
	case "chrome":
		return []string{
			"/google chrome.app/",
			"google-chrome",
			"google chrome",
		}
	case "brave":
		return []string{
			"/brave browser.app/",
			"brave-browser",
			"brave browser",
		}
	case "chromium":
		return []string{
			"/chromium.app/",
			" ungoogled-chromium",
			"/ungoogled-chromium",
			"chromium --user-data-dir",
			"chromium --type=",
		}
	case "vivaldi":
		return []string{
			"/vivaldi.app/",
			"vivaldi-bin",
			"vivaldi ",
		}
	case "comet":
		return []string{
			"/comet.app/",
			"comet --user-data-dir",
			"comet --type=",
		}
	case "arc":
		return []string{
			"/arc.app/",
			"arc --user-data-dir",
			"arc --type=",
		}
	case "ardia":
		return []string{
			"/ardia.app/",
			"ardia --user-data-dir",
			"ardia --type=",
		}
	case "edge":
		return []string{
			"/microsoft edge.app/",
			"microsoft-edge",
			"microsoft edge",
		}
	case "opera":
		return []string{
			"/opera.app/",
			"opera --user-data-dir",
			"opera --type=",
		}
	default:
		return nil
	}
}

func extractUserDataDir(line string) string {
	const flag = "--user-data-dir"
	idx := strings.Index(line, flag)
	if idx < 0 {
		return ""
	}

	rest := strings.TrimSpace(line[idx+len(flag):])
	if rest == "" {
		return ""
	}
	if rest[0] == '=' {
		rest = strings.TrimSpace(rest[1:])
	}
	if rest == "" {
		return ""
	}

	if rest[0] == '"' || rest[0] == '\'' {
		quote := rest[0]
		end := strings.IndexByte(rest[1:], quote)
		if end < 0 {
			return ""
		}
		return rest[1 : end+1]
	}

	if end := strings.Index(rest, " --"); end >= 0 {
		return strings.TrimSpace(rest[:end])
	}
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

func containsAny(line string, markers []string) bool {
	for _, marker := range markers {
		if strings.Contains(line, marker) {
			return true
		}
	}
	return false
}

func uniqPaths(paths []string) []string {
	seen := make(map[string]struct{}, len(paths))
	out := make([]string, 0, len(paths))
	for _, path := range paths {
		if path == "" {
			continue
		}
		cleanPath := filepath.Clean(path)
		if _, ok := seen[cleanPath]; ok {
			continue
		}
		seen[cleanPath] = struct{}{}
		out = append(out, cleanPath)
	}
	return out
}

func uniqStrings(vals []string) []string {
	seen := make(map[string]struct{}, len(vals))
	out := make([]string, 0, len(vals))
	for _, val := range vals {
		if val == "" {
			continue
		}
		if _, ok := seen[val]; ok {
			continue
		}
		seen[val] = struct{}{}
		out = append(out, val)
	}
	return out
}

var uninstallCmd = &cobra.Command{
	Use:   "uninstall",
	Short: "Remove native host manifests",
	RunE: func(cmd *cobra.Command, args []string) error {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}

		removed := 0
		for browser, info := range browserRegistry {
			targets, err := manifestTargetDirs(home, browser, info)
			if err != nil {
				fmt.Fprintf(os.Stderr, "warning: cannot inspect %s targets: %v\n", browser, err)
			}
			if runtime.GOOS == "linux" {
				for _, relDir := range info.linuxUnreadDirs {
					targets = append(targets, filepath.Join(home, relDir))
				}
			}
			for _, targetDir := range targets {
				for _, reg := range extensions {
					manifestFile := filepath.Join(targetDir, reg.hostName+".json")
					if err := os.Remove(manifestFile); err == nil {
						fmt.Printf("removed: %s [%s] (%s)\n", browser, reg.hostName, manifestFile)
						removed++
					}
				}
			}
		}

		if removed == 0 {
			fmt.Println("no manifests found to remove")
		}
		if found, err := uninstallLinkHandler(home); err != nil {
			fmt.Fprintf(os.Stderr, "warning: cannot remove tab link handler: %v\n", err)
		} else if found {
			fmt.Printf("removed: lbcat:// tab link handler (%s)\n", linkHandlerPath(home))
		}
		return nil
	},
}

// cellarPath matches a binary inside a Homebrew version directory: prefix, formula, binary name
var cellarPath = regexp.MustCompile(`^(.+)/Cellar/([^/]+)/[^/]+/bin/([^/]+)$`)

// stableShimPath turns a path inside a Homebrew version directory, which `brew upgrade` removes, into the link
// Homebrew keeps pointing at the current version. Any other path comes back unchanged.
func stableShimPath(path string) string {
	match := cellarPath.FindStringSubmatch(path)
	if match == nil {
		return path
	}
	prefix, formula, name := match[1], match[2], match[3]
	keg, err := filepath.EvalSymlinks(filepath.Join(prefix, "Cellar", formula))
	if err != nil {
		return path
	}
	for _, link := range []string{
		filepath.Join(prefix, "bin", name),
		filepath.Join(prefix, "opt", formula, "bin", name),
	} {
		// an unrelated file may sit at the same path, e.g. a manual install in /usr/local/bin
		if target, err := filepath.EvalSymlinks(link); err == nil && strings.HasPrefix(target, keg+string(filepath.Separator)) {
			return link
		}
	}
	return path
}

// findShimBinary locates the lbcat-shim binary.
func findShimBinary() (string, error) {
	// look next to browser-control binary
	self, err := os.Executable()
	if err == nil {
		shimPath := filepath.Join(filepath.Dir(self), "lbcat-shim")
		if _, err := os.Stat(shimPath); err == nil {
			return stableShimPath(shimPath), nil
		}
	}

	// look in common locations
	for _, dir := range []string{
		filepath.Join(os.Getenv("HOME"), ".local", "bin"),
		"/usr/local/bin",
	} {
		shimPath := filepath.Join(dir, "lbcat-shim")
		if _, err := os.Stat(shimPath); err == nil {
			return shimPath, nil
		}
	}

	return "", fmt.Errorf("lbcat-shim not found, build and install it first")
}

func init() {
	installCmd.Flags().String("extension-id", "", "also trust this Chromium extension ID or chrome-extension://<id>/ origin (default: known LBcat IDs)")
	installCmd.Flags().Bool("dev", false, "dev mode: accept unpacked extension IDs, read from dist/manifest.json")
	rootCmd.AddCommand(installCmd, uninstallCmd)
}
