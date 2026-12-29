package share

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func get(t *testing.T, s *Share, endpoint, p string) *httptest.ResponseRecorder {
	t.Helper()
	q := url.Values{"folder": {s.folders[0].ID}, "path": {p}}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", endpoint+"?"+q.Encode(), nil)
	if endpoint == "/list" {
		s.List(w, r)
	} else {
		s.File(w, r)
	}
	return w
}

func write(t *testing.T, p, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestShareStaysInsideFolder(t *testing.T) {
	base := t.TempDir()
	shared := filepath.Join(base, "shared")
	write(t, filepath.Join(base, "secret.txt"), "secret")
	write(t, filepath.Join(shared, "문서", "보고서 #1.txt"), "hello")
	s, err := New([]string{shared})
	if err != nil {
		t.Fatal(err)
	}

	if w := get(t, s, "/file", "문서/보고서 #1.txt"); w.Code != 200 || w.Body.String() != "hello" {
		t.Fatalf("shared file: %d %q", w.Code, w.Body)
	}
	if hd := get(t, s, "/file", "문서/보고서 #1.txt").Header(); !strings.HasPrefix(hd.Get("Content-Disposition"), "attachment") || hd.Get("Content-Type") != "application/octet-stream" {
		t.Errorf("a file could be shown as a page: %v", hd)
	}
	for _, p := range []string{"../secret.txt", "문서/../../secret.txt", "/../secret.txt", filepath.Join(base, "secret.txt")} {
		if w := get(t, s, "/file", p); w.Code == 200 {
			t.Errorf("%q escaped the share", p)
		}
	}
	if w := get(t, s, "/file", "문서"); w.Code != 400 {
		t.Errorf("downloading a folder: %d", w.Code)
	}

	if runtime.GOOS == "windows" {
		return // creating symlinks needs extra rights there
	}
	if err := os.Symlink(filepath.Join(base, "secret.txt"), filepath.Join(shared, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(base, filepath.Join(shared, "dirlink")); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"link", "dirlink/secret.txt"} {
		if w := get(t, s, "/file", p); w.Code == 200 {
			t.Errorf("symlink %q escaped the share", p)
		}
	}
	var entries []Entry
	if err := json.Unmarshal(get(t, s, "/list", "").Body.Bytes(), &entries); err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name != "문서" || !entries[0].Dir {
		t.Errorf("listing = %+v", entries)
	}
}

func TestRange(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "a"), "0123456789")
	s, err := New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/file?path=a&folder="+s.folders[0].ID, nil)
	r.Header.Set("Range", "bytes=4-")
	w := httptest.NewRecorder()
	s.File(w, r)
	if w.Code != 206 || w.Body.String() != "456789" {
		t.Fatalf("%d %q", w.Code, w.Body)
	}
}

func TestAddress(t *testing.T) {
	base := t.TempDir()
	shared := filepath.Join(base, "shared")
	write(t, filepath.Join(base, "secret.txt"), "secret")
	write(t, filepath.Join(shared, "영화", "1화 #1 100%.mp4"), "0123456789")
	write(t, filepath.Join(shared, "page.html"), "<script>")
	s, err := New([]string{shared})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /files/{folder}/{path...}", s.Address)
	ask := func(method, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/files/"+s.folders[0].ID+"/"+path, nil)
		r.Header.Set("Range", "bytes=4-6")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	video := url.PathEscape("영화") + "/" + url.PathEscape("1화 #1 100%.mp4")
	if w := ask("GET", video); w.Code != 206 || w.Body.String() != "456" || w.Header().Get("Content-Type") != "video/mp4" {
		t.Errorf("video: %d %q %v", w.Code, w.Body, w.Header())
	}
	if w := ask("HEAD", video); w.Code != 206 || w.Body.Len() != 0 {
		t.Errorf("HEAD: %d %q", w.Code, w.Body)
	}
	if hd := ask("GET", "page.html").Header(); hd.Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(hd.Get("Content-Disposition"), "attachment") {
		t.Errorf("a file could be shown as a page: %v", hd)
	}
	for _, p := range []string{"..%2Fsecret.txt", "..%5Csecret.txt", "%2E%2E/secret.txt", "영화/..%2F..%2Fsecret.txt"} {
		if w := ask("GET", p); w.Code < 300 {
			t.Errorf("%q escaped the share: %d", p, w.Code)
		}
	}
	if w := ask("DELETE", video); w.Code != 405 {
		t.Errorf("an address can be changed: %d", w.Code)
	}
}
