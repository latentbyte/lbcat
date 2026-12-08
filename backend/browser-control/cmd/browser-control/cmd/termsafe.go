package cmd

import (
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// termSafe makes page-controlled text safe to print in a terminal: page text, console messages, titles and URLs can
// carry ESC, OSC or C1 sequences that clear the screen, retitle the window or write the clipboard (OSC 52). C0
// controls other than newline and tab, DEL, C1 controls and invalid UTF-8 bytes become visible escapes such as \x1b.
// JSON output needs none of this: Go escapes control characters there.
func termSafe(s string) string {
	clean := true
	for _, r := range s {
		if unsafeRune(r) {
			clean = false
			break
		}
	}
	if clean {
		return s
	}
	var b strings.Builder
	b.Grow(len(s) + 16)
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			fmt.Fprintf(&b, `\x%02x`, s[i])
		case r < 0x80 && unsafeRune(r):
			fmt.Fprintf(&b, `\x%02x`, r)
		case unsafeRune(r):
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			b.WriteString(s[i : i+size])
		}
		i += size
	}
	return b.String()
}

func unsafeRune(r rune) bool {
	return (r < 0x20 && r != '\n' && r != '\t') || (r >= 0x7f && r <= 0x9f) || r == utf8.RuneError
}

// termSafeWriter applies termSafe to everything a text-mode command prints from page data
type termSafeWriter struct{ w io.Writer }

func (t termSafeWriter) Write(p []byte) (int, error) {
	if _, err := io.WriteString(t.w, termSafe(string(p))); err != nil {
		return 0, err
	}
	return len(p), nil
}
