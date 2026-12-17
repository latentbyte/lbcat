// Package usage sends the opt-in anonymous usage counts of analytics ADR 0001: app-active at
// most once per UTC day, plus command-completed for each completed command. The payload is only
// slug, surface, event and version (debug builds add debug: true, which the route files under a
// .test host and never counts). No ids, no personal data. Off by default, nothing is queued
// while off, and a failed send is dropped, never retried.
package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

const (
	Endpoint = "https://growth.lbyte.app/public/native-event-v1"
	Slug     = "lbcat"
	Surface  = "cli"

	EventAppActive        = "app-active"
	EventCommandCompleted = "command-completed"

	// sendTimeout bounds the whole report, so a slow network never holds a finished command
	sendTimeout = 2 * time.Second

	configFile = "config.json"
	// activeStampPrefix names the per-day stamp in the state dir; the file name is the only record
	activeStampPrefix = "usage-active-"
)

// release is set to "1" by release builds (scripts/dist.sh: -ldflags -X). Any other build, `go
// build` and `just install` included, is a debug build and sends debug: true
var release = ""

var versionRE = regexp.MustCompile(`^[0-9A-Za-z.+-]{1,32}$`)

// Config is the user's settings file, ~/.config/browser-control/config.json
type Config struct {
	// Usage turns anonymous usage counts on. Off by default
	Usage bool `json:"usage_counts"`
}

// Reporter sends usage events. The zero value is not usable; use New
type Reporter struct {
	ConfigPath string
	StateDir   string
	Endpoint   string
	Version    string
	Debug      bool
	Client     *http.Client
	Getenv     func(string) string
	Now        func() time.Time
}

// New returns a Reporter wired to the real config, state and network
func New() *Reporter {
	return &Reporter{
		ConfigPath: filepath.Join(protocol.ConfigDir(), configFile),
		StateDir:   protocol.StateDir(),
		Endpoint:   Endpoint,
		Version:    protocol.Version,
		Debug:      release != "1",
		Client:     &http.Client{},
		Getenv:     os.Getenv,
		Now:        time.Now,
	}
}

// LoadConfig reads the settings file; a missing or unreadable file means defaults (off)
func LoadConfig(path string) Config {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}
	}
	if json.Unmarshal(data, &c) != nil {
		return Config{}
	}
	return c
}

// SetEnabled writes the usage setting, keeping any other keys in the file
func SetEnabled(path string, enabled bool) error {
	raw := map[string]json.RawMessage{}
	if data, err := os.ReadFile(path); err == nil {
		// an unparsable file is replaced: it held nothing this command can preserve
		_ = json.Unmarshal(data, &raw)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	value, _ := json.Marshal(enabled)
	raw["usage_counts"] = value
	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}

// Blocker names the environment variable that forbids sending, or "". DO_NOT_TRACK or CI set to
// any non-empty value means never send: CI runs are not usage
func (r *Reporter) Blocker() string {
	for _, name := range []string{"DO_NOT_TRACK", "CI"} {
		if r.Getenv(name) != "" {
			return name
		}
	}
	return ""
}

// Enabled reports whether events may be sent: the setting is on and no blocker is set
func (r *Reporter) Enabled() bool {
	return r.Blocker() == "" && LoadConfig(r.ConfigPath).Usage
}

// Report counts one user-visible run of a command. app-active goes out when this UTC day has none
// yet, whether or not the command succeeded; command-completed goes out only when it did. Both
// go out at once, and the call returns when they finish or time out. It returns nothing: a
// failure never reaches the command
func (r *Reporter) Report(completed bool) {
	if !r.Enabled() || !versionRE.MatchString(r.Version) {
		return
	}
	var events []string
	if completed {
		events = append(events, EventCommandCompleted)
	}
	if r.claimToday() {
		events = append(events, EventAppActive)
	}
	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout)
	defer cancel()
	var wg sync.WaitGroup
	for _, event := range events {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r.send(ctx, event)
		}()
	}
	wg.Wait()
}

// claimToday records today's UTC date and reports whether this process is the first to do so.
// The stamp is created exclusively, so parallel commands send app-active once between them;
// a failed send waits for tomorrow. Older stamps are removed, leaving only the last date
func (r *Reporter) claimToday() bool {
	today := r.Now().UTC().Format("2006-01-02")
	if err := os.MkdirAll(r.StateDir, 0o755); err != nil {
		return false
	}
	f, err := os.OpenFile(filepath.Join(r.StateDir, activeStampPrefix+today), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return false
	}
	_ = f.Close()
	stale, _ := filepath.Glob(filepath.Join(r.StateDir, activeStampPrefix+"*"))
	for _, path := range stale {
		if !strings.HasSuffix(path, activeStampPrefix+today) {
			_ = os.Remove(path)
		}
	}
	return true
}

type payload struct {
	Slug    string `json:"slug"`
	Surface string `json:"surface"`
	Event   string `json:"event"`
	Version string `json:"version"`
	Debug   bool   `json:"debug,omitempty"`
}

// send posts one event and ignores the answer: fire and forget, never retried
func (r *Reporter) send(ctx context.Context, event string) {
	body, err := json.Marshal(payload{Slug: Slug, Surface: Surface, Event: event, Version: r.Version, Debug: r.Debug})
	if err != nil {
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.Endpoint, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := r.Client.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
}

// Status describes the setting for `browser-control usage status`
func (r *Reporter) Status() string {
	on := LoadConfig(r.ConfigPath).Usage
	switch blocker := r.Blocker(); {
	case blocker != "" && on:
		return fmt.Sprintf("on in config, but %s is set: nothing is sent", blocker)
	case blocker != "":
		return fmt.Sprintf("off (%s is set: nothing is sent either way)", blocker)
	case on:
		return "on"
	default:
		return "off"
	}
}
