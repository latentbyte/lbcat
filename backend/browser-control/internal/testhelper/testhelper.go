// Package testhelper holds helpers shared by tests across the module.
package testhelper

import (
	"os"
	"testing"
)

// TempStateDir 同 os.MkdirTemp，但避开过长的 TMPDIR：状态目录下要建 unix socket，
// 路径上限约 107 字节，深 TMPDIR（如 macOS 默认的 /var/folders/…）会让 bind 报 invalid argument。
// 太长时依次退到用户主目录、/tmp，取第一个能用且路径够短的。
func TempStateDir(t *testing.T, pattern string) string {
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
		// 状态目录下最长的 socket 路径要再加 /browser-control/ask-<16>.sock，留足余量按 56 算
		if len(dir)+56 <= 100 {
			t.Cleanup(func() { _ = os.RemoveAll(dir) })
			return dir
		}
		_ = os.RemoveAll(dir)
	}
	t.Fatal("no temp dir short enough for socket paths under TMPDIR/home//tmp")
	return ""
}
