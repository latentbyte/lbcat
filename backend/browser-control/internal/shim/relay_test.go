package shim

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

func TestRelayBrowserToDaemonOffloadsLargeResponse(t *testing.T) {
	response := &protocol.Envelope{
		ID:      "large-response",
		Type:    protocol.MsgResponse,
		Payload: json.RawMessage(`{"cmd":"page.screenshot","data":"` + strings.Repeat("x", 6*1024*1024) + `"}`),
	}
	var browserFrame bytes.Buffer
	data, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	if err := protocol.WriteFrameN(&browserFrame, data, 64*1024*1024); err != nil {
		t.Fatal(err)
	}

	var daemonFrame bytes.Buffer
	relayBrowserToDaemon(&browserFrame, &daemonFrame, t.TempDir())
	forwarded, err := protocol.ReadEnvelope(&daemonFrame)
	if err != nil {
		t.Fatalf("large response was not forwarded: %v", err)
	}
	var ref struct {
		Offload string `json:"_offload"`
	}
	if err := json.Unmarshal(forwarded.Payload, &ref); err != nil || ref.Offload == "" {
		t.Fatalf("large response was not offloaded: %v", err)
	}
	content, err := os.ReadFile(ref.Offload)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(content, response.Payload) {
		t.Fatal("offloaded payload differs from browser response")
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

// the daemon never sees a frame it could not receive, so the shim removes that frame's file itself
func TestRelayBrowserToDaemonRemovesOffloadWhenDaemonWriteFails(t *testing.T) {
	response := &protocol.Envelope{
		ID:      "large-response",
		Type:    protocol.MsgResponse,
		Payload: json.RawMessage(`{"cmd":"page.content","data":"` + strings.Repeat("x", 2*1024*1024) + `"}`),
	}
	var browserFrame bytes.Buffer
	data, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	if err := protocol.WriteFrameN(&browserFrame, data, 64*1024*1024); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	relayBrowserToDaemon(&browserFrame, failingWriter{}, dir)
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("offload files left after a failed daemon write: %v", entries)
	}
}

func TestRelayBothClosesConnectionAfterOversizedFrame(t *testing.T) {
	browserIn, browserWriter := io.Pipe()
	shimConn, daemonConn := net.Pipe()
	defer daemonConn.Close()
	offloadDir := t.TempDir()

	done := make(chan struct{})
	go func() {
		relayBoth(browserIn, io.Discard, shimConn, offloadDir)
		close(done)
	}()

	if err := binary.Write(browserWriter, binary.LittleEndian, uint32(64*1024*1024+1)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("relay remained connected after browser input failed")
	}
	var one [1]byte
	if _, err := daemonConn.Read(one[:]); err == nil {
		t.Fatal("daemon connection remained open")
	}
	_ = browserWriter.Close()
}

// stuckReader models os.Stdin on a blocking pipe: Close does not wake a pending Read
type stuckReader struct{ release chan struct{} }

func (r *stuckReader) Read([]byte) (int, error) { <-r.release; return 0, io.EOF }
func (r *stuckReader) Close() error             { return nil }

func TestRelayBothReturnsWhenDaemonDisconnects(t *testing.T) {
	t.Run("守护进程断开时即使浏览器输入仍阻塞也立即返回", func(t *testing.T) {
		browserIn := &stuckReader{release: make(chan struct{})}
		defer close(browserIn.release)
		shimConn, daemonConn := net.Pipe()

		done := make(chan struct{})
		go func() {
			relayBoth(browserIn, io.Discard, shimConn, t.TempDir())
			close(done)
		}()

		_ = daemonConn.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("守护进程断开后 shim 仍在等待浏览器输入")
		}
	})
}

func TestHandshakeForwardsAckToBrowser(t *testing.T) {
	shimEnd, daemonEnd := net.Pipe()
	defer shimEnd.Close()
	defer daemonEnd.Close()
	go func() {
		hs, err := protocol.ReadFrame(daemonEnd)
		if err != nil || !strings.Contains(string(hs), `"browser":"zen"`) {
			t.Errorf("daemon got handshake %s, err %v", hs, err)
			return
		}
		_ = protocol.WriteJSON(daemonEnd, &protocol.HandshakeAck{ID: "shim-handshake", Type: protocol.MsgHandshakeAck, ConnID: "zen-01"})
	}()

	var browserOut bytes.Buffer
	hs := protocol.Handshake{ID: "shim-handshake", Type: protocol.MsgHandshake, Role: protocol.RoleBrowser, Browser: "zen"}
	if err := handshake(shimEnd, &browserOut, &hs); err != nil {
		t.Fatal(err)
	}
	var ack protocol.HandshakeAck
	frame, err := protocol.ReadFrame(&browserOut)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(frame, &ack); err != nil || ack.Type != protocol.MsgHandshakeAck || ack.ConnID != "zen-01" {
		t.Fatalf("browser got %s, err %v", frame, err)
	}
}
