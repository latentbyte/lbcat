package cmd

import (
	"os"
	"path/filepath"
	"testing"
)

// 后台启动必须独立会话且输出落日志：关终端不带走守护进程，启动崩溃也有的查
func TestBackgroundDaemonCommandDetachesAndLogs(t *testing.T) {
	logFile, err := os.OpenFile(filepath.Join(t.TempDir(), "daemon.log"), os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer logFile.Close()

	proc := backgroundDaemonCommand("/bin/true", logFile)
	if proc.SysProcAttr == nil || !proc.SysProcAttr.Setsid {
		t.Fatalf("SysProcAttr = %+v, want Setsid", proc.SysProcAttr)
	}
	if proc.Stdout != logFile || proc.Stderr != logFile {
		t.Fatalf("Stdout/Stderr not redirected to the log file: %v / %v", proc.Stdout, proc.Stderr)
	}
	if len(proc.Args) != 3 || proc.Args[1] != "daemon" || proc.Args[2] != "start" {
		t.Fatalf("Args = %v, want [exe daemon start]", proc.Args)
	}
}
