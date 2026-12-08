package daemon

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

func writeFrameFile(t *testing.T, dir, name string, age time.Duration) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(`{"data":"big"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	when := time.Now().Add(-age)
	if err := os.Chtimes(path, when, when); err != nil {
		t.Fatal(err)
	}
	return path
}

func offloadPayload(path string) json.RawMessage {
	ref, _ := json.Marshal(map[string]string{"_offload": path})
	return ref
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// a response nobody will read must not leave its offloaded page content on disk
func TestRouterDeletesOffloadOfDroppedResponse(t *testing.T) {
	dir := t.TempDir()
	outside := writeFrameFile(t, t.TempDir(), "frame-outside.json", 0)

	reg := NewRegistry()
	router := NewRouter(reg)
	router.offloadDir = dir
	browserLocal, _ := pipePair(t)
	browserConn := reg.Add(browserLocal, &protocol.Handshake{
		ID: "h1", Type: protocol.MsgHandshake, Role: protocol.RoleBrowser, Browser: "chrome",
	})
	cliLocal, _ := pipePair(t)
	cliConn := reg.Add(cliLocal, &protocol.Handshake{
		ID: "h2", Type: protocol.MsgHandshake, Role: protocol.RoleCLI, PID: 1,
	})

	t.Run("no pending request", func(t *testing.T) {
		path := writeFrameFile(t, dir, "frame-1.json", 0)
		resp := &protocol.Envelope{ID: "unknown", Type: protocol.MsgResponse, Payload: offloadPayload(path)}
		if err := router.Route(browserConn, resp); err != nil {
			t.Fatal(err)
		}
		if exists(path) {
			t.Fatal("offload file kept for a response with no pending request")
		}
	})

	t.Run("wrong source", func(t *testing.T) {
		path := writeFrameFile(t, dir, "frame-2.json", 0)
		router.pending.Store("msg-2", pendingRequest{originID: cliConn.ID, targetID: "someone-else"})
		resp := &protocol.Envelope{ID: "msg-2", Type: protocol.MsgResponse, Payload: offloadPayload(path)}
		if err := router.Route(browserConn, resp); err != nil {
			t.Fatal(err)
		}
		if exists(path) {
			t.Fatal("offload file kept for a response from the wrong source")
		}
	})

	t.Run("origin disconnected", func(t *testing.T) {
		path := writeFrameFile(t, dir, "frame-3.json", 0)
		router.pending.Store("msg-3", pendingRequest{originID: "cli-gone", targetID: browserConn.ID})
		resp := &protocol.Envelope{ID: "msg-3", Type: protocol.MsgResponse, Payload: offloadPayload(path)}
		if err := router.Route(browserConn, resp); err != nil {
			t.Fatal(err)
		}
		if exists(path) {
			t.Fatal("offload file kept after the CLI disconnected")
		}
	})

	t.Run("only frame files in the offload dir are deleted", func(t *testing.T) {
		resp := &protocol.Envelope{ID: "unknown-2", Type: protocol.MsgResponse, Payload: offloadPayload(outside)}
		if err := router.Route(browserConn, resp); err != nil {
			t.Fatal(err)
		}
		if !exists(outside) {
			t.Fatal("daemon deleted a file outside the offload dir")
		}
	})
}

func TestSweepOffloadRemovesStaleFrames(t *testing.T) {
	dir := t.TempDir()
	stale := writeFrameFile(t, dir, "frame-old.json", offloadMaxAge+time.Minute)
	fresh := writeFrameFile(t, dir, "frame-new.json", time.Minute)
	other := writeFrameFile(t, dir, "notes.json", offloadMaxAge+time.Minute)

	if remaining := sweepOffload(dir, time.Now()); remaining != 1 {
		t.Fatalf("sweepOffload() remaining = %d, want 1 fresh frame", remaining)
	}
	if exists(stale) {
		t.Fatal("stale frame file kept")
	}
	if !exists(fresh) || !exists(other) {
		t.Fatal("sweep removed a fresh frame or a non-frame file")
	}
	if remaining := sweepOffload(filepath.Join(dir, "missing"), time.Now()); remaining != 0 {
		t.Fatalf("sweepOffload(missing dir) remaining = %d, want 0", remaining)
	}
}
