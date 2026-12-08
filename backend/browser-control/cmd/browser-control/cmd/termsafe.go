package cmd

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode/utf8"
)

// termSafe makes page-controlled text safe to print in a terminal: page text, console messages, titles and URLs can
// carry ESC, OSC or C1 sequences that clear the screen, retitle the window or write the clipboard (OSC 52). C0
// controls other than newline, tab and the CR of a CRLF, DEL, C1 controls and invalid UTF-8 bytes become visible
// escapes such as \x1b. JSON output goes through jsonText instead.
func termSafe(s string) string {
	if utf8.ValidString(s) && !strings.ContainsFunc(s, unsafeRune) {
		return s
	}
	var b strings.Builder
	b.Grow(len(s) + 16)
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			fmt.Fprintf(&b, `\x%02x`, s[i])
		case r == '\r' && strings.HasPrefix(s[i+1:], "\n"):
			// CRLF line endings (CSV files, many APIs) only end the line
			b.WriteString("\r\n")
			size = 2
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
	return (r < 0x20 && r != '\n' && r != '\t') || isDELOrC1(r)
}

func isDELOrC1(r rune) bool { return r >= 0x7f && r <= 0x9f }

// jsonText makes JSON that carries page text safe to print. JSON strings already escape ESC and other C0 controls,
// but DEL and C1 controls (U+009B is an 8-bit CSI) pass through raw from both Go and the extension's JSON.stringify;
// they become \u escapes, and invalid UTF-8 bytes \ufffd, so the JSON decodes to the same value. Text that is not
// JSON goes through termSafe.
func jsonText(b []byte) string {
	s := string(b)
	if !json.Valid(b) {
		return termSafe(s)
	}
	if utf8.ValidString(s) && !strings.ContainsFunc(s, isDELOrC1) {
		return s
	}
	var out strings.Builder
	out.Grow(len(s) + 16)
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			out.WriteString(`\ufffd`)
		case isDELOrC1(r):
			fmt.Fprintf(&out, `\u%04x`, r)
		default:
			out.WriteString(s[i : i+size])
		}
		i += size
	}
	return out.String()
}

// termSafeWriter applies termSafe to everything a text-mode command prints from page data
type termSafeWriter struct{ w io.Writer }

func (t termSafeWriter) Write(p []byte) (int, error) {
	if _, err := io.WriteString(t.w, termSafe(string(p))); err != nil {
		return 0, err
	}
	return len(p), nil
}

// stderr resolves os.Stderr on each write, so tests that swap it still capture the output
type stderr struct{}

func (stderr) Write(p []byte) (int, error) { return os.Stderr.Write(p) }
