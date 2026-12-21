// lbcat-shim is the Native Messaging bridge binary.
// The browser spawns this process; it relays frames between
// the browser's stdin/stdout and the Browser Control daemon's Unix socket.
package main

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/shim"
)

func main() {
	log.SetFlags(log.Ldate | log.Ltime | log.Lshortfile)

	// redirect logs to a file since the browser discards shim stderr
	logPath := protocol.ShimLogPath()
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err == nil {
		if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
			log.SetOutput(f)
			defer f.Close()
		}
	}

	cfg := shim.Config{
		Browser:     os.Getenv("BROWSER_CONTROL_BROWSER"),
		ExtensionID: os.Getenv("BROWSER_CONTROL_EXTENSION_ID"),
		Profile:     os.Getenv("BROWSER_CONTROL_PROFILE"),
	}
	if v, err := strconv.Atoi(os.Getenv("BROWSER_CONTROL_MANIFEST_VERSION")); err == nil {
		cfg.ManifestVersion = v
	}

	// Chrome 传入来源和可选窗口句柄，Firefox 传入清单路径和扩展 ID
	if len(os.Args) > 1 {
		arg := os.Args[1]
		if strings.HasPrefix(arg, "chrome-extension://") {
			cfg.ExtensionID = arg
		} else if len(os.Args) > 2 {
			cfg.ExtensionID = os.Args[2]
		}
	}

	// prefer parent-process detection because Chromium forks also pass
	// chrome-extension:// origins and otherwise look like Chrome
	if detectedBrowser := detectBrowserFromParent(); detectedBrowser != "" {
		cfg.Browser = detectedBrowser
	}
	if cfg.Browser == "" && len(os.Args) > 1 && strings.HasPrefix(os.Args[1], "chrome-extension://") {
		cfg.Browser = "chrome"
	}

	if cfg.Browser == "" {
		cfg.Browser = "unknown"
	}

	log.Printf("shim starting: browser=%s ext=%s pid=%d ppid=%d",
		cfg.Browser, cfg.ExtensionID, os.Getpid(), os.Getppid())

	if err := shim.Run(cfg); err != nil {
		log.Fatalf("shim exiting with error: %v", err)
	}
	log.Printf("shim exiting normally: browser=%s", cfg.Browser)
}

// detectBrowserFromParent identifies the browser by inspecting the parent
// process name. The browser spawns the shim directly via Native Messaging,
// so os.Getppid() gives us the browser's PID.
func detectBrowserFromParent() string {
	ppid := os.Getppid()
	name := parentProcessName(ppid)
	if name == "" {
		return ""
	}
	return matchBrowserName(name)
}

// parentProcessName returns the executable name of the given PID.
func parentProcessName(pid int) string {
	switch runtime.GOOS {
	case "linux":
		// /proc/<pid>/comm contains the process name (max 15 chars, no path)
		data, err := os.ReadFile(fmt.Sprintf("/proc/%d/comm", pid))
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(data))
	case "darwin":
		// ps -p <pid> -o comm= gives the full executable path
		out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "comm=").Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	default:
		return ""
	}
}

// matchBrowserName maps a process name (or path) to a known browser identifier.
// it checks the base name of the executable against known browser names.
func matchBrowserName(procName string) string {
	// normalize: take the base name, lowercase it
	base := strings.ToLower(filepath.Base(procName))

	// exact match so words like search never map to arc
	if base == "arc" {
		return "arc"
	}

	// map of process name patterns to browser identifiers
	// order matters: more specific matches first
	browsers := []struct {
		patterns []string
		name     string
	}{
		{[]string{"zen"}, "zen"},
		{[]string{"waterfox"}, "waterfox"},
		{[]string{"librewolf"}, "librewolf"},
		{[]string{"floorp"}, "floorp"},
		{[]string{"brave"}, "brave"},
		{[]string{"comet"}, "comet"},
		{[]string{"ardia"}, "ardia"},
		{[]string{"vivaldi"}, "vivaldi"},
		{[]string{"opera"}, "opera"},
		{[]string{"edge", "msedge"}, "edge"},
		{[]string{"chromium"}, "chromium"},
		{[]string{"chrome", "google chrome", "google-chrome"}, "chrome"},
		{[]string{"firefox"}, "firefox"},
	}

	for _, b := range browsers {
		for _, p := range b.patterns {
			if base == p || strings.Contains(base, p) {
				return b.name
			}
		}
	}
	return ""
}
