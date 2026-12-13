package cmd

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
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

const daemonHelperEnv = "LBBC_DAEMON_HELPER"

// 子进程入口：普通测试运行时直接返回，被当作守护进程启动时阻塞等信号
func TestDaemonHelperProcess(t *testing.T) {
	if os.Getenv(daemonHelperEnv) != "1" {
		return
	}
	time.Sleep(time.Hour)
}

func startDaemonHelper(t *testing.T, exe string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(exe, "-test.run=^TestDaemonHelperProcess$")
	cmd.Env = append(os.Environ(), daemonHelperEnv+"=1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	return cmd
}

func skipWithoutProc(t *testing.T) {
	t.Helper()
	if _, err := os.Stat("/proc/self/exe"); err != nil {
		t.Skip("no /proc on this platform")
	}
}

// PID 被无关进程复用时不能照着文件发 SIGTERM：tail 的命令行里带着 browser-control 字样也照样拒绝
// （身份按 /proc/<pid>/exe 核对，不看名字和命令行）
func TestDaemonStopRefusesReusedPID(t *testing.T) {
	skipWithoutProc(t)
	tail, err := exec.LookPath("tail")
	if err != nil {
		t.Skipf("tail unavailable: %v", err)
	}
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	logPath := filepath.Join(t.TempDir(), "browser-control", "daemon.log")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(logPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(tail, "-f", logPath)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	writePIDFile(t, strconv.Itoa(cmd.Process.Pid))

	err = daemonStopCmd.RunE(daemonStopCmd, nil)
	if err == nil || !strings.Contains(err.Error(), "not a browser-control daemon") {
		t.Fatalf("RunE() error = %v, want refusal for reused pid", err)
	}
	if probeErr := cmd.Process.Signal(syscall.Signal(0)); probeErr != nil {
		t.Fatalf("reused pid should still be alive: %v", probeErr)
	}
}

func copyExecutableTo(t *testing.T, src, dst string) string {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return dst
}

// 改名复制的二进制自己启动的守护进程，自己 stop 时按 exe 身份能对上，不被误拒
func TestDaemonStopRenamedBinaryDaemon(t *testing.T) {
	skipWithoutProc(t)
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	copyPath := copyExecutableTo(t, selfExe, filepath.Join(t.TempDir(), "renamed-bctl"))

	helper := startDaemonHelper(t, copyPath)
	if err := checkDaemonPIDForSelf(helper.Process.Pid, copyPath); err != nil {
		t.Fatalf("renamed-binary daemon refused: %v", err)
	}
}

// 就地升级后旧二进制被删，/proc/<pid>/exe 变成 "<path> (deleted)"：仍要认出是自己启动的进程
func TestDaemonStopDeletedExeDaemon(t *testing.T) {
	skipWithoutProc(t)
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	copyPath := copyExecutableTo(t, selfExe, filepath.Join(t.TempDir(), "upgraded-bctl"))
	helper := startDaemonHelper(t, copyPath)
	if err := os.Remove(copyPath); err != nil {
		t.Fatal(err)
	}
	if err := checkDaemonPIDForSelf(helper.Process.Pid, copyPath); err != nil {
		t.Fatalf("daemon from a deleted (upgraded) binary refused: %v", err)
	}
}

// 无关进程的 exe 被删同样显示 (deleted)，仍必须拒绝
func TestDaemonStopDeletedExeUnrelatedRefused(t *testing.T) {
	skipWithoutProc(t)
	sleepPath, err := exec.LookPath("sleep")
	if err != nil {
		t.Skipf("sleep unavailable: %v", err)
	}
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	copyPath := copyExecutableTo(t, sleepPath, filepath.Join(t.TempDir(), "not-the-daemon"))
	cmd := exec.Command(copyPath, "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	if err := os.Remove(copyPath); err != nil {
		t.Fatal(err)
	}
	err = checkDaemonPIDForSelf(cmd.Process.Pid, selfExe)
	if err == nil || !strings.Contains(err.Error(), "not a browser-control daemon") {
		t.Fatalf("checkDaemonPIDForSelf() = %v, want refusal for unrelated deleted binary", err)
	}
	if probeErr := cmd.Process.Signal(syscall.Signal(0)); probeErr != nil {
		t.Fatalf("unrelated pid should still be alive: %v", probeErr)
	}
}

// 活进程仍按原行为收 SIGTERM：守护进程与 CLI 是同一个二进制，exe 对得上
func TestDaemonStopSignalsLivePID(t *testing.T) {
	skipWithoutProc(t)
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	helper := startDaemonHelper(t, selfExe)
	exited := make(chan error, 1)
	go func() { exited <- helper.Wait() }()
	writePIDFile(t, strconv.Itoa(helper.Process.Pid))

	if err := daemonStopCmd.RunE(daemonStopCmd, nil); err != nil {
		t.Fatalf("RunE() error = %v", err)
	}
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		t.Fatal("live PID did not exit after daemon stop")
	}
}
