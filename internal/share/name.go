package share

import (
	"errors"
	"path/filepath"
	"runtime"
	"strings"
)

// ErrName is returned for a name that this computer can't store.
var ErrName = errors.New("this name can't be used")

const forbidden = `<>:"|?*\`

// checkName refuses what a person typed, rather than changing it silently.
func checkName(name string) error {
	if name == "." || unfinished(name) || strings.ContainsRune(name, 0) ||
		runtime.GOOS == "windows" && (strings.ContainsAny(name, forbidden) || strings.TrimRight(name, ". ") != name) {
		return ErrName
	}
	return nil
}

// storable adapts the path of a file from another computer, which may allow
// names that this one doesn't.
func storable(name, goos string) string {
	parts := strings.Split(compose(name), "/")
	if goos == "windows" {
		for i, p := range parts {
			p = strings.Map(func(r rune) rune {
				if r < ' ' || strings.ContainsRune(forbidden, r) {
					return '_'
				}
				return r
			}, p)
			if t := strings.TrimRight(p, ". "); t != p {
				p = t + "_"
			}
			if !filepath.IsLocal(p) { // CON, NUL and the like
				p = "_" + p
			}
			parts[i] = p
		}
	}
	return strings.Join(parts, "/")
}

// compose joins the letters of Korean syllables. Macs often store them apart,
// which other systems show as "ㅎㅏㄴㄱㅡㄹ".
func compose(s string) string {
	const (
		lead, vowel, tail, syllable = 0x1100, 0x1161, 0x11A7, 0xAC00
		leads, vowels, tails        = 19, 21, 28
	)
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if n := len(out) - 1; n >= 0 {
			last := out[n]
			if last >= lead && last < lead+leads && r >= vowel && r < vowel+vowels {
				out[n] = syllable + ((last-lead)*vowels+r-vowel)*tails
				continue
			}
			if last >= syllable && last < syllable+leads*vowels*tails && (last-syllable)%tails == 0 && r > tail && r < tail+tails {
				out[n] = last + r - tail
				continue
			}
		}
		out = append(out, r)
	}
	return string(out)
}
