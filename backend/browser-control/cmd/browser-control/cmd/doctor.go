package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/spf13/cobra"
)

type doctorStatus string

const (
	doctorOK   doctorStatus = "ok"
	doctorFail doctorStatus = "fail"
	doctorSkip doctorStatus = "skip"
	// a problem worth fixing that does not fail the run
	doctorWarn doctorStatus = "warn"
)

type doctorCheck struct {
	Name   string       `json:"name"`
	Status doctorStatus `json:"status"`
	Detail string       `json:"detail"`
	Fix    string       `json:"fix,omitempty"`
}

// doctorEnv holds what the checks read from the machine, so tests can supply a fake home and daemon
type doctorEnv struct {
	findShim     func() (string, error)
	manifestDirs func(browser string, info browserInfo) ([]string, error)
	socketPath   string
	connect      func() ([]doctorPeer, error)
	goos         string // picks the install hint
}

// doctorPeer is a daemon connection; the other fields are what LBcat in a browser reported, if anything
type doctorPeer struct {
	ID               string
	ExtensionVersion string
	UserScripts      *bool // nil when not reported
}

const (
	fixRunInstall  = "run `browser-control install`, then restart the browser"
	fixUnpacked    = "; for an unpacked Chromium build add `--extension-id <id>`"
	fixShimFirst   = "install the tools first (see the shim check), then " + fixRunInstall
	fixUpgradeCLI  = "update the CLI: `brew upgrade lbcat`, or `just browser-control-install` from an lbcat checkout"
	fixUpgradeExt  = "update the LBcat extension in the browser (extensions page or add-on store)"
	fixUserScripts = "Chrome or Edge: on LBcat's details page under extensions, turn on Allow User Scripts " +
		"(before Chrome 138 or Edge 144: turn on Developer mode); Firefox or Zen: press Request Permission in LBcat"
	fixNoVersion = "LBcat did not report its version; older builds do so only once an agent window exists: run `browser-control agent-window create`, then doctor again"
)

// installToolsFix is the hint for a missing shim, in the words of the user's OS
func installToolsFix(goos string) string {
	if goos == "linux" {
		return "install the tools: `brew install latentbyte/tap/lbcat` with Homebrew on Linux, " +
			"or `just browser-control-install` from an lbcat checkout (needs Go and just)"
	}
	return "install the tools: `brew install latentbyte/tap/lbcat` on macOS, or `just browser-control-install` from an lbcat checkout"
}

// manifestFix is the hint for a missing or broken manifest: installing needs the shim first
func manifestFix(style, shimPath string) string {
	if shimPath == "" {
		return fixShimFirst
	}
	if style == "chrome" {
		return fixRunInstall + fixUnpacked
	}
	return fixRunInstall
}

// sameFile compares paths after resolving symlinks, e.g. a Homebrew link to the Cellar binary
func sameFile(a, b string) bool {
	if ra, err := filepath.EvalSymlinks(a); err == nil {
		a = ra
	}
	if rb, err := filepath.EvalSymlinks(b); err == nil {
		b = rb
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

var doctorCmd = &cobra.Command{
	Use:   "doctor",
	Short: "Check the shim, host manifests, daemon and extension connection",
	Long: `Runs each setup check in order and prints a fix for the ones that fail:
the lbcat-shim binary, the native messaging host manifest of every detected
browser, the daemon socket, whether a browser with LBcat is connected, and
whether that browser allows user scripts.
A manifest that names a shim inside a Homebrew version directory is repaired in
place, because upgrades remove that directory.
Exits non-zero when a check fails.`,
	RunE: func(cmd *cobra.Command, args []string) error {
		home, err := os.UserHomeDir()
		if err != nil {
			return fmt.Errorf("cannot determine home directory: %w", err)
		}
		checks := runDoctor(doctorEnv{
			findShim: findShimBinary,
			manifestDirs: func(browser string, info browserInfo) ([]string, error) {
				return manifestTargetDirs(home, browser, info)
			},
			socketPath: protocol.SocketPath(),
			connect:    connectPeers,
			goos:       runtime.GOOS,
		})
		if err := writeDoctorReport(cmd.OutOrStdout(), checks, flagJSON); err != nil {
			return err
		}
		failed := 0
		for _, c := range checks {
			if c.Status == doctorFail {
				failed++
			}
		}
		if failed > 0 {
			cmd.SilenceUsage = true
			return fmt.Errorf("%d check(s) failed", failed)
		}
		return nil
	},
}

func connectPeers() ([]doctorPeer, error) {
	c, err := connectBrowser()
	if err != nil {
		return nil, err
	}
	ids := c.Peers()
	browsers := browserPeers(ids)
	peers := make([]doctorPeer, 0, len(ids))
	for _, id := range ids {
		peer := doctorPeer{ID: id}
		if slices.Contains(browsers, id) {
			// a failed request closes the client's connection, so reconnect before asking again
			// script.status answers without an agent window; agentWindow.status covers LBcat builds whose
			// script.status does not report a version
			for _, cmd := range []string{"script.status", "agentWindow.status"} {
				if c == nil {
					c, _ = cli.Connect()
				}
				if c == nil {
					break
				}
				status, err := extensionStatus(c, id, cmd)
				if err != nil {
					c.Close()
					c = nil
					// only a refusal is worth another question; a silent browser would just time out again
					var refused *cli.CommandError
					if !errors.As(err, &refused) {
						break
					}
					continue
				}
				if status.UserScriptsAPI != nil {
					peer.UserScripts = status.UserScriptsAPI
				}
				if status.ExtensionVersion != "" {
					peer.ExtensionVersion = status.ExtensionVersion
					break
				}
			}
		}
		peers = append(peers, peer)
	}
	if c != nil {
		c.Close()
	}
	return peers, nil
}

// a doctor run should not stall on a browser whose extension is asleep or wedged
const extensionVersionTimeout = 2 * time.Second

type extensionReport struct {
	ExtensionVersion string `json:"extensionVersion"`
	UserScriptsAPI   *bool  `json:"userScriptsApi"`
}

// extensionStatus asks a browser connection how LBcat is doing; fields stay empty when it does not answer with them
// in time. An error means the request failed and the client is no longer usable.
func extensionStatus(c *cli.Client, id, cmd string) (extensionReport, error) {
	resp, err := c.RequestWithTimeout(id, cli.ExtCommand{Cmd: cmd}, extensionVersionTimeout)
	if err != nil {
		return extensionReport{}, err
	}
	var status struct {
		Data extensionReport `json:"data"`
	}
	if json.Unmarshal(resp, &status) != nil {
		return extensionReport{}, nil
	}
	return status.Data, nil
}

func runDoctor(env doctorEnv) []doctorCheck {
	shimCheck, shimPath := checkShim(env.findShim, env.goos)
	checks := []doctorCheck{shimCheck}
	checks = append(checks, checkManifests(env.manifestDirs, shimPath)...)
	daemon, peers := checkDaemon(env.socketPath, env.connect)
	extension := checkExtension(daemon, peers)
	checks = append(checks, daemon, extension)
	if extension.Status == doctorOK {
		checks = append(checks, checkVersions(protocol.Version, peers))
		if userScripts, reported := checkUserScripts(peers); reported {
			checks = append(checks, userScripts)
		}
	}
	return checks
}

func checkShim(find func() (string, error), goos string) (doctorCheck, string) {
	path, err := find()
	if err != nil {
		return doctorCheck{Name: "shim", Status: doctorFail, Detail: err.Error(), Fix: installToolsFix(goos)}, ""
	}
	info, err := os.Stat(path)
	if err != nil {
		return doctorCheck{Name: "shim", Status: doctorFail, Detail: err.Error(), Fix: installToolsFix(goos)}, ""
	}
	if info.Mode()&0o111 == 0 {
		return doctorCheck{Name: "shim", Status: doctorFail, Detail: path + " is not executable", Fix: "chmod +x '" + path + "'"}, path
	}
	return doctorCheck{Name: "shim", Status: doctorOK, Detail: path}, path
}

// checkManifests reports one line per detected browser: ok when any of its manifest dirs holds a valid manifest
func checkManifests(dirsFor func(string, browserInfo) ([]string, error), shimPath string) []doctorCheck {
	browsers := make([]string, 0, len(browserRegistry))
	for browser := range browserRegistry {
		browsers = append(browsers, browser)
	}
	sort.Strings(browsers)

	var checks []doctorCheck
	for _, browser := range browsers {
		info := browserRegistry[browser]
		dirs, err := dirsFor(browser, info)
		if len(dirs) == 0 {
			continue
		}
		name := "manifest " + browser
		fix := manifestFix(info.manifestStyle, shimPath)
		check := doctorCheck{Name: name, Status: doctorFail, Detail: "no manifest in " + strings.Join(dirs, ", "), Fix: fix}
		if err != nil {
			check.Detail += fmt.Sprintf(" (profile scan: %v)", err)
		}
		// every directory, not only the first valid one: another profile may still read an old path
		var repairs string
		for _, dir := range dirs {
			path := filepath.Join(dir, protocol.HostName+".json")
			if old, err := repairVersionedShim(path); err != nil {
				repairs += fmt.Sprintf(" (cannot replace old Homebrew path in %s: %v)", path, err)
			} else if old != "" {
				repairs += " (repaired " + path + ": shim was " + old + "; restart the browser if it does not connect)"
			}
		}
		for _, dir := range dirs {
			path := filepath.Join(dir, protocol.HostName+".json")
			manifest, problem, found := inspectManifest(path, info.manifestStyle)
			if !found {
				continue
			}
			if problem == "" {
				check = doctorCheck{Name: name, Status: doctorOK, Detail: path}
				if shimPath != "" && !sameFile(manifest.Path, shimPath) {
					check.Detail += " (shim " + manifest.Path + ")"
				}
				break
			}
			check = doctorCheck{Name: name, Status: doctorFail, Detail: path + ": " + problem, Fix: fix}
		}
		check.Detail += repairs
		checks = append(checks, check)
	}
	if len(checks) == 0 {
		return []doctorCheck{{
			Name:   "manifests",
			Status: doctorFail,
			Detail: "no supported browser profile found",
			Fix:    "start a supported browser once so its profile exists, then " + manifestFix("", shimPath),
		}}
	}
	return checks
}

type hostManifest struct {
	Name              string   `json:"name"`
	Path              string   `json:"path"`
	AllowedOrigins    []string `json:"allowed_origins"`
	AllowedExtensions []string `json:"allowed_extensions"`
}

// inspectManifest returns the manifest, a problem description ("" when valid) and whether the file exists
func inspectManifest(path, style string) (hostManifest, string, bool) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return hostManifest{}, "", false
	}
	if err != nil {
		return hostManifest{}, err.Error(), true
	}
	var m hostManifest
	if err := json.Unmarshal(data, &m); err != nil {
		return hostManifest{}, "invalid JSON: " + err.Error(), true
	}
	if m.Name != protocol.HostName {
		return m, fmt.Sprintf("host name %q, want %q", m.Name, protocol.HostName), true
	}
	allowed := m.AllowedOrigins
	if style == "firefox" {
		allowed = m.AllowedExtensions
	}
	if len(allowed) == 0 {
		return m, "no allowed extension IDs", true
	}
	if style != "firefox" {
		for _, origin := range allowed {
			if !validChromeOrigin(origin) {
				return m, fmt.Sprintf("malformed allowed_origins entry %q, want chrome-extension://<id>/", origin), true
			}
		}
	}
	info, err := os.Stat(m.Path)
	if err != nil {
		return m, "shim " + m.Path + " is missing", true
	}
	if info.Mode()&0o111 == 0 {
		return m, "shim " + m.Path + " is not executable", true
	}
	return m, "", true
}

// repairVersionedShim points a manifest that names a shim inside a Homebrew version directory at the stable link and
// keeps everything else in the file. It returns the replaced path, or "" when there was nothing to repair.
func repairVersionedShim(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", nil // inspectManifest reports it
	}
	var manifest map[string]any
	if json.Unmarshal(data, &manifest) != nil || manifest["name"] != protocol.HostName {
		return "", nil
	}
	old, _ := manifest["path"].(string)
	stable := stableShimPath(old)
	if stable == old {
		return "", nil
	}
	manifest["path"] = stable
	if data, err = json.MarshalIndent(manifest, "", "  "); err != nil {
		return "", err
	}
	return old, writeManifest(path, data)
}

// checkDaemon skips rather than fails a missing socket: the shim starts the daemon when a browser with LBcat
// opens, so the extension check carries that failure
func checkDaemon(socketPath string, connect func() ([]doctorPeer, error)) (doctorCheck, []doctorPeer) {
	if _, err := os.Stat(socketPath); err != nil {
		return doctorCheck{
			Name:   "daemon",
			Status: doctorSkip,
			Detail: "not running (no socket at " + socketPath + "); the shim starts it when a browser with LBcat opens",
		}, nil
	}
	peers, err := connect()
	if err != nil {
		return doctorCheck{
			Name:   "daemon",
			Status: doctorFail,
			Detail: firstLine(err.Error()),
			Fix:    "stale socket or stopped daemon: run `browser-control daemon start --background`; logs in " + protocol.StateDir(),
		}, nil
	}
	return doctorCheck{Name: "daemon", Status: doctorOK, Detail: socketPath}, peers
}

func checkExtension(daemon doctorCheck, peers []doctorPeer) doctorCheck {
	if daemon.Status == doctorFail {
		return doctorCheck{Name: "extension", Status: doctorSkip, Detail: "daemon unreachable"}
	}
	browsers := browserPeers(peerIDs(peers))
	if len(browsers) == 0 {
		return doctorCheck{
			Name:   "extension",
			Status: doctorFail,
			Detail: "no browser connected",
			Fix:    "open a browser with LBcat enabled; in LBcat Settings, Browser Control shows the state and a Retry button",
		}
	}
	return doctorCheck{Name: "extension", Status: doctorOK, Detail: strings.Join(browsers, ", ")}
}

func peerIDs(peers []doctorPeer) []string {
	ids := make([]string, len(peers))
	for i, p := range peers {
		ids[i] = p.ID
	}
	return ids
}

// checkVersions compares the CLI version with each connected browser's LBcat version and names the side to update
func checkVersions(cliVersion string, peers []doctorPeer) doctorCheck {
	browsers := browserPeers(peerIDs(peers))
	parts := []string{"cli " + cliVersion}
	var fixes []string
	cliOld, extOld, unknown, silent := false, false, false, false
	for _, p := range peers {
		if !slices.Contains(browsers, p.ID) {
			continue
		}
		version := p.ExtensionVersion
		if version == "" {
			version = "unknown"
			silent = true
		}
		parts = append(parts, "extension "+version+" ("+p.ID+")")
		switch cmp, ok := compareVersions(cliVersion, p.ExtensionVersion); {
		case !ok:
			unknown = true
		case cmp < 0:
			cliOld = true
		case cmp > 0:
			extOld = true
		}
	}
	if cliOld {
		fixes = append(fixes, fixUpgradeCLI)
	}
	if extOld {
		fixes = append(fixes, fixUpgradeExt)
	}
	switch {
	case cliOld || extOld:
	case silent:
		fixes = append(fixes, fixNoVersion)
	case unknown:
		fixes = append(fixes, "versions could not be compared; update both the CLI and the extension")
	}
	check := doctorCheck{Name: "versions", Status: doctorOK, Detail: strings.Join(parts, ", ")}
	if len(fixes) > 0 {
		check.Status = doctorWarn
		check.Fix = strings.Join(fixes, "; ")
	}
	return check
}

// checkUserScripts warns about browsers that do not let LBcat run userscripts; reported is false when none said
func checkUserScripts(peers []doctorPeer) (check doctorCheck, reported bool) {
	var allowed, blocked []string
	for _, p := range peers {
		switch {
		case p.UserScripts == nil:
		case *p.UserScripts:
			allowed = append(allowed, p.ID)
		default:
			blocked = append(blocked, p.ID)
		}
	}
	if len(blocked) > 0 {
		return doctorCheck{
			Name:   "user scripts",
			Status: doctorWarn,
			Detail: "not allowed in " + strings.Join(blocked, ", ") + ", so no userscript runs there",
			Fix:    fixUserScripts,
		}, true
	}
	return doctorCheck{Name: "user scripts", Status: doctorOK, Detail: "allowed in " + strings.Join(allowed, ", ")}, len(allowed) > 0
}

// compareVersions compares plain x.y.z versions; ok is false when either is not one
func compareVersions(a, b string) (int, bool) {
	pa, okA := parseVersion(a)
	pb, okB := parseVersion(b)
	if !okA || !okB {
		return 0, false
	}
	for i := range pa {
		if pa[i] != pb[i] {
			if pa[i] < pb[i] {
				return -1, true
			}
			return 1, true
		}
	}
	return 0, true
}

func parseVersion(v string) ([3]int, bool) {
	var out [3]int
	fields := strings.Split(v, ".")
	if len(fields) != 3 {
		return out, false
	}
	for i, f := range fields {
		n, err := strconv.Atoi(f)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(s, "\n")
	return line
}

func writeDoctorReport(w io.Writer, checks []doctorCheck, asJSON bool) error {
	if asJSON {
		data, err := json.Marshal(map[string]any{"cmd": "doctor", "data": checks})
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(w, string(data))
		return err
	}
	for _, c := range checks {
		label := string(c.Status)
		if c.Status == doctorFail {
			label = "FAIL"
		}
		if _, err := fmt.Fprintf(w, "%-5s %-18s %s\n", label, c.Name, c.Detail); err != nil {
			return err
		}
		if c.Fix != "" {
			if _, err := fmt.Fprintf(w, "      fix: %s\n", c.Fix); err != nil {
				return err
			}
		}
	}
	return nil
}

func init() {
	rootCmd.AddCommand(doctorCmd)
}
