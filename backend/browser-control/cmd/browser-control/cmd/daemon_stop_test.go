package cmd

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
)

func writePIDFile(t *testing.T, content string) {
	t.Helper()
	if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(protocol.PIDPath(), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

// 进程已退出时 PID 文件就是残留：停不掉的应是文件本身，说清并删掉，而不是像信号发错了
func TestDaemonStopWithStalePIDFile(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	done := exec.Command("true")
	if err := done.Run(); err != nil {
		t.Fatal(err)
	}
	deadPID := done.Process.Pid

	for name, content := range map[string]string{
		"纯数字":      strconv.Itoa(deadPID),
		"带换行":      strconv.Itoa(deadPID) + "\n",
		"带前后空白与换行": " " + strconv.Itoa(deadPID) + "\n",
	} {
		t.Run(name, func(t *testing.T) {
			writePIDFile(t, content)
			err := daemonStopCmd.RunE(daemonStopCmd, nil)
			if err == nil || !strings.Contains(err.Error(), "stale PID file") {
				t.Fatalf("RunE() error = %v, want stale PID file message", err)
			}
			if _, statErr := os.Stat(protocol.PIDPath()); !os.IsNotExist(statErr) {
				t.Fatalf("stale PID file still present (stat err = %v)", statErr)
			}
		})
	}
}

// pid <= 0 不是进程号：0 和负数在 kill 语义里有特殊含义，必须在发信号前拦下
func TestDaemonStopRejectsNonPositivePID(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	for _, content := range []string{"0", "-1", "-99\n"} {
		writePIDFile(t, content)
		err := daemonStopCmd.RunE(daemonStopCmd, nil)
		if err == nil || !strings.Contains(err.Error(), "invalid PID file") {
			t.Fatalf("content %q: RunE() error = %v, want invalid PID file", content, err)
		}
	}
}

// PID 被别的进程复用时不能照着文件发 SIGTERM，先确认 /proc 里的命令行还是守护进程
func TestDaemonStopRefusesReusedPID(t *testing.T) {
	if _, err := os.Stat("/proc/self/cmdline"); err != nil {
		t.Skip("no /proc on this platform")
	}
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	sleep := exec.Command("sleep", "30")
	if err := sleep.Start(); err != nil {
		t.Skipf("sleep unavailable: %v", err)
	}
	t.Cleanup(func() {
		_ = sleep.Process.Kill()
		_ = sleep.Wait()
	})
	writePIDFile(t, strconv.Itoa(sleep.Process.Pid))

	err := daemonStopCmd.RunE(daemonStopCmd, nil)
	if err == nil || !strings.Contains(err.Error(), "not a browser-control daemon") {
		t.Fatalf("RunE() error = %v, want refusal for reused pid", err)
	}
	if probeErr := sleep.Process.Signal(syscall.Signal(0)); probeErr != nil {
		t.Fatalf("reused pid should still be alive: %v", probeErr)
	}
}

// 活进程仍按原行为收 SIGTERM
func TestDaemonStopSignalsLivePID(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	sleep := exec.Command("sleep", "30")
	sleep.Args[0] = "browser-control"
	if err := sleep.Start(); err != nil {
		t.Skipf("sleep unavailable: %v", err)
	}
	defer func() {
		_ = sleep.Process.Kill()
	}()
	exited := make(chan error, 1)
	go func() { exited <- sleep.Wait() }()
	writePIDFile(t, strconv.Itoa(sleep.Process.Pid))

	if err := daemonStopCmd.RunE(daemonStopCmd, nil); err != nil {
		t.Fatalf("RunE() error = %v", err)
	}
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		t.Fatal("live PID did not exit after daemon stop")
	}
}
