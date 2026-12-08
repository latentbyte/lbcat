package daemon

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The shim writes browser frames over the socket cap to OffloadDir()/frame-*.json and the CLI deletes each file
// after reading it. Files no CLI reads (dropped responses, CLI timeouts, unread events) hold page text and
// screenshots, so the daemon removes them: at once for a response it drops, and in a sweep of old files.
const offloadMaxAge = 10 * time.Minute

var offloadPrefix = []byte(`{"_offload":`)

// offloadFile returns the frame file a payload refers to, or "" when the payload is not an offload reference
// or points outside dir.
func offloadFile(dir string, payload json.RawMessage) string {
	if !bytes.HasPrefix(bytes.TrimSpace(payload), offloadPrefix) {
		return ""
	}
	var ref struct {
		Offload string `json:"_offload"`
	}
	if json.Unmarshal(payload, &ref) != nil || ref.Offload == "" {
		return ""
	}
	path := filepath.Clean(ref.Offload)
	if filepath.Dir(path) != filepath.Clean(dir) || !isFrameFile(filepath.Base(path)) {
		log.Printf("router: ignoring offload reference outside %s", dir)
		return ""
	}
	return path
}

func isFrameFile(name string) bool {
	return strings.HasPrefix(name, "frame-") && strings.HasSuffix(name, ".json")
}

// sweepOffload removes frame files older than offloadMaxAge and returns how many frame files remain.
func sweepOffload(dir string, now time.Time) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("offload sweep: %v", err)
		}
		return 0
	}
	remaining := 0
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !isFrameFile(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if now.Sub(info.ModTime()) < offloadMaxAge {
			remaining++
			continue
		}
		if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("offload sweep: %v", err)
			remaining++
		}
	}
	return remaining
}

// dropOffload deletes the frame file of an envelope the router will not deliver.
func (rt *Router) dropOffload(payload json.RawMessage) {
	path := offloadFile(rt.offloadDir, payload)
	if path == "" {
		return
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("router: removing offload file: %v", err)
	}
}

// SweepOffload removes stale frame files now and, while frame files remain, again after offloadMaxAge. Routing an
// offloaded frame re-arms it, so an idle daemon with an empty offload dir sets no timer.
func (rt *Router) SweepOffload() {
	rt.sweepMu.Lock()
	defer rt.sweepMu.Unlock()
	rt.sweepTimer = nil
	if sweepOffload(rt.offloadDir, time.Now()) > 0 {
		rt.armSweepLocked()
	}
}

func (rt *Router) armSweep() {
	rt.sweepMu.Lock()
	defer rt.sweepMu.Unlock()
	rt.armSweepLocked()
}

func (rt *Router) armSweepLocked() {
	if rt.sweepTimer == nil {
		rt.sweepTimer = time.AfterFunc(offloadMaxAge, rt.SweepOffload)
	}
}
