package browsercontrol

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	internalcli "github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol/model"
)

func withBrowserWait(t *testing.T, wait time.Duration) {
	t.Helper()
	previous := internalcli.BrowserWait
	internalcli.BrowserWait = wait
	t.Cleanup(func() { internalcli.BrowserWait = previous })
}

// answerTabList answers the agent window check and replies to every other request with no tabs
func answerTabList(browser net.Conn) {
	go func() {
		for {
			env, err := protocol.ReadEnvelope(browser)
			if err != nil {
				return
			}
			payload := json.RawMessage(`{"data":[]}`)
			if strings.Contains(string(env.Payload), `"agentWindow.status"`) {
				payload = json.RawMessage(`{"cmd":"agentWindow.status","data":{"windowId":7,"markerTabId":8}}`)
			}
			_ = protocol.WriteEnvelope(browser, &protocol.Envelope{ID: env.ID, Type: protocol.MsgResponse, Payload: payload})
		}
	}()
}

// connectLater registers a browser after delay, as when the extension reconnects
func connectLater(t *testing.T, name string, delay time.Duration) {
	t.Helper()
	registered := make(chan net.Conn, 1)
	timer := time.AfterFunc(delay, func() {
		browser, err := net.Dial("unix", protocol.SocketPath())
		if err != nil {
			t.Error(err)
			return
		}
		if err := protocol.WriteJSON(browser, &protocol.Handshake{ID: "late-browser", Type: protocol.MsgHandshake, Role: protocol.RoleBrowser, Browser: name}); err == nil {
			_, _ = protocol.ReadFrame(browser)
		}
		answerTabList(browser)
		registered <- browser
	})
	t.Cleanup(func() {
		timer.Stop()
		select {
		case browser := <-registered:
			_ = browser.Close()
		default:
		}
	})
}

func TestListTabsWaitsForBrowserToRegister(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	startTestDaemon(t)
	client, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	connectLater(t, "zen", 300*time.Millisecond)

	if _, err := client.ListTabs(context.Background(), ListTabsOptions{}); err != nil {
		t.Fatalf("ListTabs before the browser registered: %v", err)
	}
}

func TestListTabsWaitsForRequestedBrowser(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	startTestDaemon(t)
	answerTabList(connectTestBrowser(t, "chrome"))
	client, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	// chrome is already up; the requested zen registers a moment later
	connectLater(t, "zen", 300*time.Millisecond)

	if _, err := client.ListTabs(context.Background(), ListTabsOptions{BrowserID: "zen"}); err != nil {
		t.Fatalf("ListTabs for zen: %v", err)
	}
}

func TestListTabsGivesUpAfterBrowserWait(t *testing.T) {
	withBrowserWait(t, 300*time.Millisecond)
	startTestDaemon(t)
	client, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	start := time.Now()
	_, err = client.ListTabs(context.Background(), ListTabsOptions{})
	if err == nil || err.Error() != "no browsers connected" {
		t.Fatalf("err = %v", err)
	}
	if elapsed := time.Since(start); elapsed < 300*time.Millisecond || elapsed > 2*time.Second {
		t.Fatalf("waited %v", elapsed)
	}
}

func TestListTabsStopsWaitingWhenContextEnds(t *testing.T) {
	withBrowserWait(t, 5*time.Second)
	startTestDaemon(t)
	client, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := client.ListTabs(ctx, ListTabsOptions{}); err == nil {
		t.Fatal("ListTabs succeeded with no browser")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("waited %v past the context deadline", elapsed)
	}
}

func TestTargetReady(t *testing.T) {
	cases := []struct {
		connected []string
		requested string
		want      bool
	}{
		{nil, "", false},
		{[]string{"zen-01"}, "", true},
		{[]string{"chrome-01"}, "zen", false},
		{[]string{"chrome-01", "zen-01"}, "zen", true},
		{[]string{"zen-01"}, "zen-01", true},
		// ambiguous names fail at once instead of waiting
		{[]string{"zen-01", "zen-02"}, "zen", true},
	}
	for _, tc := range cases {
		if got := targetReady(tc.connected, model.BrowserID(tc.requested)); got != tc.want {
			t.Errorf("targetReady(%v, %q) = %v, want %v", tc.connected, tc.requested, got, tc.want)
		}
	}
}
