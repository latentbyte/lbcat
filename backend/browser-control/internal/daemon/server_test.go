package daemon

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

// tempStateDir 同 MkdirTemp，但避开过长的 TMPDIR：状态目录下要建 unix socket，路径上限约 107 字节，
// 深 TMPDIR（如 macOS 默认的 /var/folders/…）会让 bind 报 invalid argument。太长时依次退到用户主目录、/tmp。
func tempStateDir(t *testing.T, pattern string) string {
	t.Helper()
	bases := []string{""}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		bases = append(bases, home)
	}
	bases = append(bases, "/tmp")
	for _, base := range bases {
		dir, err := os.MkdirTemp(base, pattern)
		if err != nil {
			continue
		}
		if len(dir)+56 <= 100 {
			t.Cleanup(func() { _ = os.RemoveAll(dir) })
			return dir
		}
		_ = os.RemoveAll(dir)
	}
	t.Fatal("no temp dir short enough for socket paths under TMPDIR/home//tmp")
	return ""
}

func TestServerListenKeepsActiveSocket(t *testing.T) {
	stateHome := tempStateDir(t, "bc-")
	t.Setenv("XDG_STATE_HOME", stateHome)

	first := NewServer()
	if err := first.Listen(); err != nil {
		t.Fatal(err)
	}
	defer first.Shutdown()

	second := NewServer()
	if err := second.Listen(); err == nil {
		second.Shutdown()
		t.Fatal("第二个守护进程不应替换正在使用的 socket")
	}

	conn, err := net.DialTimeout("unix", protocol.SocketPath(), time.Second)
	if err != nil {
		t.Fatalf("第一个守护进程的 socket 应继续可用: %v", err)
	}
	_ = conn.Close()
}

func TestServerListenChecksExistingSocket(t *testing.T) {
	t.Run("旧守护进程的 socket 不被替换", func(t *testing.T) {
		stateHome := tempStateDir(t, "bc-")
		t.Setenv("XDG_STATE_HOME", stateHome)
		if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
			t.Fatal(err)
		}

		listener, err := net.Listen("unix", protocol.SocketPath())
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()

		server := NewServer()
		if err := server.Listen(); err == nil {
			server.Shutdown()
			t.Fatal("不应替换旧守护进程的 socket")
		}
		conn, err := net.DialTimeout("unix", protocol.SocketPath(), time.Second)
		if err != nil {
			t.Fatalf("旧守护进程的 socket 应继续可用: %v", err)
		}
		_ = conn.Close()
	})
}

func TestServerServeStopsWithOpenConnections(t *testing.T) {
	t.Run("收到停止信号时关闭活跃连接并清理 socket 与 PID 文件", func(t *testing.T) {
		stateHome := tempStateDir(t, "bc-")
		t.Setenv("XDG_STATE_HOME", stateHome)

		server := NewServer()
		if err := server.Listen(); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		served := make(chan struct{})
		go func() {
			_ = server.Serve(ctx)
			server.Shutdown()
			close(served)
		}()

		// one registered peer and one stuck before its handshake
		peer, err := net.DialTimeout("unix", protocol.SocketPath(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer peer.Close()
		if err := protocol.WriteJSON(peer, &protocol.Handshake{ID: "hs", Type: protocol.MsgHandshake, Role: protocol.RoleCLI}); err != nil {
			t.Fatal(err)
		}
		if _, err := protocol.ReadFrame(peer); err != nil {
			t.Fatal(err)
		}
		silent, err := net.DialTimeout("unix", protocol.SocketPath(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer silent.Close()

		cancel()
		select {
		case <-served:
		case <-time.After(2 * time.Second):
			t.Fatal("活跃连接阻塞了守护进程退出")
		}
		if _, err := os.Stat(protocol.PIDPath()); !os.IsNotExist(err) {
			t.Fatalf("PID 文件应被删除: %v", err)
		}
		if _, err := protocol.ReadFrame(peer); err == nil {
			t.Fatal("已注册连接应被关闭")
		}

		next := NewServer()
		if err := next.Listen(); err != nil {
			t.Fatalf("退出后应释放锁供新守护进程启动: %v", err)
		}
		next.Shutdown()
	})
}

func TestServerHandshakeAckReportsVersions(t *testing.T) {
	t.Run("握手应答带上守护进程版本和支持的最低扩展版本", func(t *testing.T) {
		stateHome := tempStateDir(t, "bc-")
		t.Setenv("XDG_STATE_HOME", stateHome)

		server := NewServer()
		if err := server.Listen(); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer func() {
			cancel()
			server.Shutdown()
		}()
		go func() { _ = server.Serve(ctx) }()

		conn, err := net.DialTimeout("unix", protocol.SocketPath(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		hs := protocol.Handshake{ID: "hs", Type: protocol.MsgHandshake, Role: protocol.RoleBrowser, Browser: "chrome", VMVersion: "4.35.49"}
		if err := protocol.WriteJSON(conn, &hs); err != nil {
			t.Fatal(err)
		}
		frame, err := protocol.ReadFrame(conn)
		if err != nil {
			t.Fatal(err)
		}
		var ack protocol.HandshakeAck
		if err := json.Unmarshal(frame, &ack); err != nil {
			t.Fatal(err)
		}
		if ack.Type != protocol.MsgHandshakeAck || ack.DaemonVersion != protocol.Version || ack.MinExtensionVersion != protocol.MinExtensionVersion {
			t.Fatalf("握手应答 = %+v, 想要 daemon_version %q 和 min_extension_version %q", ack, protocol.Version, protocol.MinExtensionVersion)
		}
	})
}
