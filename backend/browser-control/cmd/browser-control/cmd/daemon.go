package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/daemon"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/protocol"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/tablink"
	"github.com/spf13/cobra"
)

// 后台守护进程要独立会话（关终端不跟着死），输出进日志文件（崩溃时能查）
func backgroundDaemonCommand(exe string, logFile *os.File) *exec.Cmd {
	proc := exec.Command(exe, "daemon", "start")
	proc.Stdout = logFile
	proc.Stderr = logFile
	proc.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return proc
}

var daemonCmd = &cobra.Command{
	Use:   "daemon",
	Short: "Manage the Browser Control daemon",
}

var daemonStartCmd = &cobra.Command{
	Use:   "start",
	Short: "Start the daemon",
	RunE: func(cmd *cobra.Command, args []string) error {
		background, _ := cmd.Flags().GetBool("background")
		if background {
			// re-exec ourselves without --background
			exe, err := os.Executable()
			if err != nil {
				return err
			}
			if err := os.MkdirAll(protocol.StateDir(), 0o700); err != nil {
				return fmt.Errorf("creating state dir: %w", err)
			}
			logFile, err := os.OpenFile(protocol.LogPath(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
			if err != nil {
				return fmt.Errorf("opening daemon log: %w", err)
			}
			defer logFile.Close()
			proc := backgroundDaemonCommand(exe, logFile)
			if err := proc.Start(); err != nil {
				return fmt.Errorf("forking daemon: %w", err)
			}
			fmt.Fprintf(os.Stderr, "daemon started in background (pid %d, log %s)\n", proc.Process.Pid, protocol.LogPath())
			return nil
		}

		srv := daemon.NewServer()
		if err := srv.Listen(); err != nil {
			return err
		}
		defer srv.Shutdown()

		ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
		defer cancel()
		go tablink.Run(ctx)

		fmt.Fprintf(os.Stderr, "daemon started (pid %d, socket %s)\n", os.Getpid(), protocol.SocketPath())
		return srv.Serve(ctx)
	},
}

var daemonStopCmd = &cobra.Command{
	Use:   "stop",
	Short: "Stop the running daemon",
	RunE: func(cmd *cobra.Command, args []string) error {
		pidPath := protocol.PIDPath()
		data, err := os.ReadFile(pidPath)
		if err != nil {
			return fmt.Errorf("daemon not running (no PID file at %s)", pidPath)
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
		if err != nil {
			return fmt.Errorf("invalid PID file: %w", err)
		}
		if pid <= 0 {
			return fmt.Errorf("invalid PID file: pid %d is not a process id", pid)
		}
		proc, err := os.FindProcess(pid)
		if err != nil {
			return fmt.Errorf("process %d not found: %w", pid, err)
		}
		// FindProcess 对不存在的 pid 也成功，SIGTERM 才报错；先探一次，残留 PID 文件直接清理并说清
		if err := proc.Signal(syscall.Signal(0)); processGone(err) {
			return stalePIDFileError(pidPath, pid)
		}
		if err := checkDaemonPID(pid); err != nil {
			return err
		}
		if err := proc.Signal(syscall.SIGTERM); err != nil {
			if processGone(err) {
				return stalePIDFileError(pidPath, pid)
			}
			return fmt.Errorf("sending SIGTERM to %d: %w", pid, err)
		}
		fmt.Fprintf(os.Stderr, "sent SIGTERM to daemon (pid %d)\n", pid)
		return nil
	},
}

// PID 文件里的 pid 可能已被别的进程复用：Linux 上读得到 /proc/<pid>/exe 时，按可执行文件身份核对
// （与自身解析后的路径一致，或同目录的 browser-control-daemon），对不上就拒绝发信号；
// 读不到（非 Linux、无 /proc、权限不足）时放行，保持旧行为。按名字/命令行匹配不行：改名启动的
// 守护进程会被误拒，命令行里恰好含 browser-control 的无关进程会被误放。
func checkDaemonPID(pid int) error {
	selfExe, err := os.Executable()
	if err != nil {
		return nil
	}
	return checkDaemonPIDForSelf(pid, selfExe)
}

func checkDaemonPIDForSelf(pid int, selfExe string) error {
	allowed, known := pidMatchesDaemonExe(pid, selfExe)
	if known && !allowed {
		return fmt.Errorf("pid %d in PID file is not a browser-control daemon (pid was reused?); not signalling it", pid)
	}
	return nil
}

func pidMatchesDaemonExe(pid int, selfExe string) (allowed, known bool) {
	if runtime.GOOS != "linux" {
		return false, false
	}
	pidExe, err := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
	if err != nil {
		return false, false
	}
	// 就地升级把旧二进制删掉后，readlink 返回 "<path> (deleted)"，先剥掉后缀再对身份
	pidExe = strings.TrimSuffix(pidExe, " (deleted)")
	self, err := resolveExePath(selfExe)
	if err != nil {
		return false, false
	}
	pidResolved, err := resolveExePath(pidExe)
	if err != nil {
		return false, false
	}
	if pidResolved == self {
		return true, true
	}
	// 独立守护进程二进制与 CLI 装在同一目录，启动的也是同一个守护服务
	sibling := filepath.Join(filepath.Dir(self), "browser-control-daemon")
	if resolved, err := resolveExePath(sibling); err == nil && pidResolved == resolved {
		return true, true
	}
	return false, true
}

func resolveExePath(path string) (string, error) {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved, nil
	}
	return filepath.Abs(path)
}

func processGone(err error) bool {
	return err != nil && (errors.Is(err, syscall.ESRCH) || errors.Is(err, os.ErrProcessDone))
}

// 守护进程已退出、PID 文件残留：删掉文件并明说，不让用户以为信号发错了
func stalePIDFileError(pidPath string, pid int) error {
	_ = os.Remove(pidPath)
	return fmt.Errorf("daemon not running (stale PID file at %s removed; pid %d is gone)", pidPath, pid)
}

var daemonStatusCmd = &cobra.Command{
	Use:   "status",
	Short: "Show daemon status and connected browsers",
	RunE: func(cmd *cobra.Command, args []string) error {
		// try to query the daemon over the socket (the real check)
		c, err := cli.Connect()
		if err != nil {
			return reportDaemonDown(cmd, "not running", err)
		}
		defer c.Close()

		resp, err := c.Request("daemon", cli.ExtCommand{Cmd: "status"})
		if err != nil {
			return reportDaemonDown(cmd, "running but not responding", err)
		}

		if flagJSON {
			fmt.Println(daemonStatusJSON(resp))
			return nil
		}

		var result struct {
			Data struct {
				PID         int             `json:"pid"`
				Socket      string          `json:"socket"`
				Connections json.RawMessage `json:"connections"`
				History     json.RawMessage `json:"history"`
			} `json:"data"`
		}
		if err := json.Unmarshal(resp, &result); err != nil {
			fmt.Println(jsonText(resp))
			return nil
		}

		fmt.Printf("daemon: running (pid %d)\n", result.Data.PID)
		fmt.Printf("socket: %s\n", result.Data.Socket)

		var conns []struct {
			ID      string `json:"id"`
			Role    string `json:"role"`
			Browser string `json:"browser,omitempty"`
		}
		json.Unmarshal(result.Data.Connections, &conns)

		browsers := 0
		for _, conn := range conns {
			if conn.Role == "browser" {
				browsers++
			}
		}
		fmt.Printf("browsers: %d connected\n", browsers)
		for _, conn := range conns {
			if conn.Role == "browser" {
				fmt.Printf("  %s (%s)\n", conn.ID, conn.Browser)
			}
		}

		// display connection history
		var history []struct {
			Time    string `json:"time"`
			Event   string `json:"event"`
			ID      string `json:"id"`
			Role    string `json:"role"`
			Browser string `json:"browser,omitempty"`
		}
		json.Unmarshal(result.Data.History, &history)

		// filter to browser events only (cli connect/disconnect is noise)
		var browserHistory []struct {
			Time    string `json:"time"`
			Event   string `json:"event"`
			ID      string `json:"id"`
			Role    string `json:"role"`
			Browser string `json:"browser,omitempty"`
		}
		for _, evt := range history {
			if evt.Role == "browser" {
				browserHistory = append(browserHistory, evt)
			}
		}

		if len(browserHistory) > 0 {
			n, _ := cmd.Flags().GetInt("history")
			if n <= 0 {
				n = 5
			}
			start := 0
			if len(browserHistory) > n {
				start = len(browserHistory) - n
			}
			shown := browserHistory[start:]
			fmt.Printf("\nrecent browser events (last %d of %d, use --history N for more):\n", len(shown), len(browserHistory))
			for _, evt := range shown {
				label := evt.ID
				if evt.Browser != "" {
					label = fmt.Sprintf("%s (%s)", evt.ID, evt.Browser)
				}
				fmt.Printf("  %s  %-13s  %s\n", evt.Time, evt.Event, label)
			}
		}

		return nil
	},
}

// daemonStatusJSON 给运行中的答复补上与未运行形状相同的 data.running/state，其余字段原样透传；
// 解析不了就按原样输出（与文本路径的容错一致）
func daemonStatusJSON(resp []byte) string {
	var env struct {
		Cmd  string         `json:"cmd"`
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(resp, &env); err != nil || env.Data == nil {
		return jsonText(resp)
	}
	if env.Cmd == "" {
		env.Cmd = "status"
	}
	env.Data["running"] = true
	env.Data["state"] = "running"
	out, err := json.Marshal(map[string]any{"cmd": env.Cmd, "data": env.Data})
	if err != nil {
		return jsonText(resp)
	}
	return jsonText(out)
}

// a status check that cannot reach the daemon still answers --json with a machine-readable shape, and prints
// the connect error as the next step, the way `browsers` hints when nothing is connected
func reportDaemonDown(cmd *cobra.Command, state string, cause error) error {
	out := cmd.OutOrStdout()
	if flagJSON {
		data, err := json.Marshal(map[string]any{
			"cmd":  "daemon",
			"data": map[string]any{"running": false, "state": state},
		})
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintln(out, string(data)); err != nil {
			return err
		}
	} else if _, err := fmt.Fprintln(out, "daemon: "+state); err != nil {
		return err
	}
	fmt.Fprintln(cmd.ErrOrStderr(), cause.Error())
	return nil
}

func init() {
	daemonStartCmd.Flags().Bool("background", false, "start daemon in background and return immediately")
	daemonStatusCmd.Flags().Int("history", 5, "number of recent connection events to show")
	daemonCmd.AddCommand(daemonStartCmd, daemonStopCmd, daemonStatusCmd)
	rootCmd.AddCommand(daemonCmd)
}
