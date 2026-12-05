package tablink

import (
	"context"
	"slices"
	"testing"
	"time"

	internalcli "github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol"
)

// reconnectingClient reports no browsers until its browsers register, as right after the extension reconnects
type reconnectingClient struct {
	fakeClient
	registerAfter int
	calls         int
	browsers      []browsercontrol.BrowserStatus
}

func (r *reconnectingClient) Status(context.Context) (browsercontrol.Status, error) {
	r.calls++
	if r.calls <= r.registerAfter {
		return browsercontrol.Status{}, nil
	}
	return browsercontrol.Status{Browsers: r.browsers}, nil
}

func withBrowserWait(t *testing.T, wait time.Duration) {
	t.Helper()
	previous := internalcli.BrowserWait
	internalcli.BrowserWait = wait
	t.Cleanup(func() { internalcli.BrowserWait = previous })
}

func TestConnectedWaitsForBrowserToRegister(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	client := &reconnectingClient{registerAfter: 3, browsers: []browsercontrol.BrowserStatus{{ID: "zen-02", Name: "zen"}}}

	connected, err := Connected(context.Background(), client, "")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(connected, []string{"zen-02"}) {
		t.Fatalf("connected = %v, want [zen-02]", connected)
	}
}

func TestConnectedWaitsForLinkedBrowserUnderNewID(t *testing.T) {
	withBrowserWait(t, 2*time.Second)
	firefox := browsercontrol.BrowserStatus{ID: "firefox-01", Name: "firefox"}
	// firefox is already up; zen comes back under a new ID a moment later
	client := &steppedClient{steps: []browsercontrol.Status{
		{Browsers: []browsercontrol.BrowserStatus{firefox}},
		{Browsers: []browsercontrol.BrowserStatus{firefox}},
		{Browsers: []browsercontrol.BrowserStatus{firefox, {ID: "zen-02", Name: "zen"}}},
	}}

	start := time.Now()
	connected, err := Connected(context.Background(), client, "zen-01")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(connected, "zen-02") {
		t.Fatalf("connected = %v, want zen-02 once zen re-registers", connected)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("waited %v; a stale link ID should stop waiting once its browser name registers", elapsed)
	}
}

func TestConnectedGivesUpAfterBrowserWait(t *testing.T) {
	withBrowserWait(t, 200*time.Millisecond)
	client := &reconnectingClient{registerAfter: 1 << 30}

	connected, err := Connected(context.Background(), client, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(connected) != 0 {
		t.Fatalf("connected = %v, want none", connected)
	}
}

// steppedClient returns each status in turn, then repeats the last
type steppedClient struct {
	fakeClient
	steps []browsercontrol.Status
	calls int
}

func (s *steppedClient) Status(context.Context) (browsercontrol.Status, error) {
	i := min(s.calls, len(s.steps)-1)
	s.calls++
	return s.steps[i], nil
}
