package cli

import (
	"net"
	"os"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

// fakeDaemon answers each CLI handshake with peersFor(attempt)
func fakeDaemon(t *testing.T, peersFor func(attempt int) []string) *atomic.Int32 {
	t.Helper()
	stateHome, err := os.MkdirTemp("/tmp", "bc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(stateHome) })
	t.Setenv("XDG_STATE_HOME", stateHome)
	if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", protocol.SocketPath())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	var attempts atomic.Int32
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			attempt := int(attempts.Add(1))
			go func() {
				defer conn.Close()
				if _, err := protocol.ReadFrame(conn); err != nil {
					return
				}
				_ = protocol.WriteJSON(conn, &protocol.HandshakeAck{Type: protocol.MsgHandshakeAck, ConnID: "cli-01", Peers: peersFor(attempt)})
				_, _ = protocol.ReadFrame(conn)
			}()
		}
	}()
	return &attempts
}

func withBrowserWait(t *testing.T, wait time.Duration) {
	t.Helper()
	previous := BrowserWait
	BrowserWait = wait
	t.Cleanup(func() { BrowserWait = previous })
}

func TestConnectBrowserWaitsForBrowserToRegister(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	// the browser registers after the CLI's first two handshakes, as after a popup Retry
	attempts := fakeDaemon(t, func(attempt int) []string {
		if attempt < 3 {
			return []string{"cli-02"}
		}
		return []string{"cli-02", "zen-01"}
	})
	c, err := ConnectBrowser(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if got := BrowserPeers(c.Peers()); len(got) != 1 || got[0] != "zen-01" {
		t.Fatalf("browser peers = %v after %d attempts", got, attempts.Load())
	}
}

func TestConnectBrowserGivesUpAfterWait(t *testing.T) {
	withBrowserWait(t, 300*time.Millisecond)
	fakeDaemon(t, func(int) []string { return nil })
	start := time.Now()
	c, err := ConnectBrowser(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if elapsed := time.Since(start); elapsed < 300*time.Millisecond || elapsed > 2*time.Second {
		t.Fatalf("waited %v", elapsed)
	}
	if len(BrowserPeers(c.Peers())) != 0 {
		t.Fatalf("peers = %v", c.Peers())
	}
}

func TestConnectBrowserReturnsAtOnceWhenBrowserIsConnected(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	attempts := fakeDaemon(t, func(int) []string { return []string{"zen-01"} })
	c, err := ConnectBrowser(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if attempts.Load() != 1 {
		t.Fatalf("attempts = %d", attempts.Load())
	}
}

func TestConnectBrowserWaitsUntilReady(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	// chrome is already up; the requested zen registers on the third handshake
	attempts := fakeDaemon(t, func(attempt int) []string {
		if attempt < 3 {
			return []string{"chrome-01"}
		}
		return []string{"chrome-01", "zen-01"}
	})
	c, err := ConnectBrowser(func(browsers []string) bool { return slices.Contains(browsers, "zen-01") })
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if attempts.Load() != 3 || !slices.Contains(c.Peers(), "zen-01") {
		t.Fatalf("peers = %v after %d attempts", c.Peers(), attempts.Load())
	}
}
