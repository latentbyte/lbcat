package cmd

import "testing"

func TestBrowserReadyFollowsSelection(t *testing.T) {
	previousBrowser, previousSession := flagBrowser, flagSession
	t.Cleanup(func() { flagBrowser, flagSession = previousBrowser, previousSession })
	flagSession = ""
	t.Setenv("BROWSER_CONTROL_BROWSER", "")
	t.Setenv("BROWSER_CONTROL_SESSION", "")

	flagBrowser = ""
	if browserReady(nil) || !browserReady([]string{"chrome-01"}) {
		t.Fatal("without a selection any browser is ready")
	}
	flagBrowser = "zen"
	if browserReady([]string{"chrome-01"}) {
		t.Fatal("zen requested but only chrome connected")
	}
	if !browserReady([]string{"chrome-01", "zen-01"}) {
		t.Fatal("zen by name should be ready")
	}
	flagBrowser = "zen-02"
	if browserReady([]string{"zen-01"}) || !browserReady([]string{"zen-02"}) {
		t.Fatal("exact ID must be connected")
	}
	// ambiguous names fail fast in resolveBrowser; waiting would not help
	flagBrowser = "zen"
	if !browserReady([]string{"zen-01", "zen-02"}) {
		t.Fatal("ambiguous selection should not wait")
	}
}
