package usage

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"
)

type sink struct {
	mu     sync.Mutex
	bodies []map[string]any
	server *httptest.Server
}

func newSink(t *testing.T) *sink {
	t.Helper()
	s := &sink{}
	s.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		if req.Method != http.MethodPost || req.Header.Get("Content-Type") != "application/json" {
			t.Errorf("request = %s %q", req.Method, req.Header.Get("Content-Type"))
		}
		s.mu.Lock()
		s.bodies = append(s.bodies, body)
		s.mu.Unlock()
		w.WriteHeader(http.StatusBadRequest) // the allowlist may not have landed: the answer is ignored
	}))
	t.Cleanup(s.server.Close)
	return s
}

func (s *sink) events() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, b := range s.bodies {
		out = append(out, b["event"].(string))
	}
	sort.Strings(out)
	return out
}

func newReporter(t *testing.T, s *sink, env map[string]string, enabled bool) *Reporter {
	t.Helper()
	dir := t.TempDir()
	r := &Reporter{
		ConfigPath: filepath.Join(dir, "config", "config.json"),
		StateDir:   filepath.Join(dir, "state"),
		Endpoint:   s.server.URL,
		Version:    "4.35.125",
		Debug:      true,
		Client:     s.server.Client(),
		Getenv:     func(name string) string { return env[name] },
		Now:        func() time.Time { return time.Date(2026, 12, 17, 8, 0, 0, 0, time.UTC) },
	}
	if enabled {
		if err := SetEnabled(r.ConfigPath, true); err != nil {
			t.Fatal(err)
		}
	}
	return r
}

func TestOffByDefaultSendsNothing(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, false)
	r.Report(true)
	if got := s.events(); len(got) != 0 {
		t.Fatalf("events while off = %v", got)
	}
	if _, err := os.Stat(r.StateDir); !os.IsNotExist(err) {
		t.Fatalf("state written while off: %v", err)
	}
	if r.Status() != "off" {
		t.Fatalf("Status() = %q", r.Status())
	}
}

func TestOptInSendsPayloadWithOnlyTheContractFields(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	r.Report(true)
	if got := s.events(); len(got) != 2 || got[0] != EventAppActive || got[1] != EventCommandCompleted {
		t.Fatalf("events = %v", got)
	}
	for _, body := range s.bodies {
		want := map[string]any{"slug": "lbcat", "surface": "cli", "version": "4.35.125", "debug": true}
		delete(body, "event")
		if len(body) != 4 || body["slug"] != want["slug"] || body["surface"] != want["surface"] || body["version"] != want["version"] || body["debug"] != true {
			t.Fatalf("payload = %v", body)
		}
	}
}

func TestReleaseBuildOmitsDebug(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	r.Debug = false
	r.Report(true)
	for _, body := range s.bodies {
		if _, ok := body["debug"]; ok {
			t.Fatalf("release payload has debug: %v", body)
		}
	}
}

func TestAppActiveOncePerUTCDay(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	r.Report(true)
	r.Report(true)
	if got := s.events(); len(got) != 3 { // app-active once, command-completed twice
		t.Fatalf("events = %v", got)
	}
	r.Now = func() time.Time { return time.Date(2026, 12, 18, 0, 1, 0, 0, time.UTC) }
	r.Report(true)
	if got := s.events(); len(got) != 5 {
		t.Fatalf("events after next UTC day = %v", got)
	}
	stamps, _ := filepath.Glob(filepath.Join(r.StateDir, activeStampPrefix+"*"))
	if len(stamps) != 1 {
		t.Fatalf("stamps = %v, want only the last date", stamps)
	}
}

func TestParallelCommandsSendAppActiveOnce(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r.Report(true)
		}()
	}
	wg.Wait()
	active := 0
	for _, e := range s.events() {
		if e == EventAppActive {
			active++
		}
	}
	if active != 1 {
		t.Fatalf("app-active sent %d times", active)
	}
}

func TestDoNotTrackAndCIBlockSending(t *testing.T) {
	for _, name := range []string{"DO_NOT_TRACK", "CI"} {
		t.Run(name, func(t *testing.T) {
			s := newSink(t)
			r := newReporter(t, s, map[string]string{name: "1"}, true)
			r.Report(true)
			if got := s.events(); len(got) != 0 {
				t.Fatalf("events with %s set = %v", name, got)
			}
			if r.Enabled() {
				t.Fatalf("Enabled() with %s set", name)
			}
		})
	}
}

func TestFailedSendIsNotRetried(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	s.server.Close()
	r.Report(true) // must return, quietly
	r.Report(true)
	if got := len(s.bodies); got != 0 {
		t.Fatalf("bodies after server closed = %d", got)
	}
}

func TestSetEnabledKeepsOtherKeys(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{"other":1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := SetEnabled(path, true); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	var got map[string]any
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	if got["other"] != float64(1) || got["usage_counts"] != true {
		t.Fatalf("config = %s", data)
	}
	if err := SetEnabled(path, false); err != nil || LoadConfig(path).Usage {
		t.Fatalf("off failed: %v", err)
	}
}

func TestBadVersionSendsNothing(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	r.Version = "not a version!"
	r.Report(true)
	if got := s.events(); len(got) != 0 {
		t.Fatalf("events = %v", got)
	}
}

func TestFailedCommandCountsAppActiveOnly(t *testing.T) {
	s := newSink(t)
	r := newReporter(t, s, nil, true)
	r.Report(false)
	if got := s.events(); len(got) != 1 || got[0] != EventAppActive {
		t.Fatalf("events after a failed command = %v", got)
	}
	r.Report(false) // same day: nothing more
	if got := s.events(); len(got) != 1 {
		t.Fatalf("events after a second failed command = %v", got)
	}
	r.Report(true)
	if got := s.events(); len(got) != 2 || got[1] != EventCommandCompleted {
		t.Fatalf("events after a completed command = %v", got)
	}
}

func TestFailedCommandSendsNothingWhileOffOrBlocked(t *testing.T) {
	s := newSink(t)
	newReporter(t, s, nil, false).Report(false)
	newReporter(t, s, map[string]string{"CI": "true"}, true).Report(false)
	if got := s.events(); len(got) != 0 {
		t.Fatalf("events = %v", got)
	}
}
