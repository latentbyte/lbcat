package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/spf13/cobra"
)

type doctorStatus string

const (
	doctorOK   doctorStatus = "ok"
	doctorFail doctorStatus = "fail"
	doctorSkip doctorStatus = "skip"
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
	connect      func() ([]string, error)
}

const (
	fixInstallTools = "install the tools: `brew install latentbyte/tap/lbcat` on macOS, or `just browser-control-install` from an lbcat checkout"
	fixRunInstall   = "run `browser-control install`, then restart the browser"
	fixUnpacked     = "; for an unpacked Chromium build add `--extension-id <id>`"
	fixShimFirst    = "install the tools first (see the shim check), then " + fixRunInstall
)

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
browser, the daemon socket, and whether a browser with LBcat is connected.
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

func connectPeers() ([]string, error) {
	c, err := cli.ConnectBrowser()
	if err != nil {
		return nil, err
	}
	defer c.Close()
	return c.Peers(), nil
}

func runDoctor(env doctorEnv) []doctorCheck {
	shimCheck, shimPath := checkShim(env.findShim)
	checks := []doctorCheck{shimCheck}
	checks = append(checks, checkManifests(env.manifestDirs, shimPath)...)
	daemon, peers := checkDaemon(env.socketPath, env.connect)
	checks = append(checks, daemon, checkExtension(daemon, peers))
	return checks
}

func checkShim(find func() (string, error)) (doctorCheck, string) {
	path, err := find()
	if err != nil {
		return doctorCheck{Name: "shim", Status: doctorFail, Detail: err.Error(), Fix: fixInstallTools}, ""
	}
	info, err := os.Stat(path)
	if err != nil {
		return doctorCheck{Name: "shim", Status: doctorFail, Detail: err.Error(), Fix: fixInstallTools}, ""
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
	info, err := os.Stat(m.Path)
	if err != nil {
		return m, "shim " + m.Path + " is missing", true
	}
	if info.Mode()&0o111 == 0 {
		return m, "shim " + m.Path + " is not executable", true
	}
	return m, "", true
}

// checkDaemon skips rather than fails a missing socket: the shim starts the daemon when a browser with LBcat
// opens, so the extension check carries that failure
func checkDaemon(socketPath string, connect func() ([]string, error)) (doctorCheck, []string) {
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

func checkExtension(daemon doctorCheck, peers []string) doctorCheck {
	if daemon.Status == doctorFail {
		return doctorCheck{Name: "extension", Status: doctorSkip, Detail: "daemon unreachable"}
	}
	browsers := browserPeers(peers)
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
