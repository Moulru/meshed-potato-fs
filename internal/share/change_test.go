package share

import (
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func do(s *Share, method, endpoint, body string, q map[string]string) *httptest.ResponseRecorder {
	v := url.Values{"folder": {s.folders[0].ID}}
	for k, x := range q {
		v.Set(k, x)
	}
	r := httptest.NewRequest(method, endpoint+"?"+v.Encode(), strings.NewReader(body))
	w := httptest.NewRecorder()
	switch endpoint {
	case "/upload":
		s.Upload(w, r)
	case "/folder":
		s.NewFolder(w, r)
	case "/move":
		s.Move(w, r)
	case "/delete":
		s.Delete(w, r)
	}
	return w
}

func there(p ...string) bool {
	_, err := os.Lstat(filepath.Join(p...))
	return err == nil
}

func TestChanges(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "shared")
	write(t, filepath.Join(dir, "a.txt"), "a")
	write(t, filepath.Join(dir, "b.txt"), "b")
	write(t, filepath.Join(base, "secret"), "s")
	s, err := New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		method, endpoint string
		q                map[string]string
		want             int
	}{
		{"POST", "/folder", map[string]string{"path": "새 폴더"}, 204},
		{"POST", "/folder", map[string]string{"path": "새 폴더"}, 409},
		{"POST", "/folder", map[string]string{"path": "../out"}, 204}, // lands inside
		{"POST", "/move", map[string]string{"path": "a.txt", "to": "b.txt"}, 409},
		{"POST", "/move", map[string]string{"path": "a.txt", "to": "새 폴더/c.txt"}, 204},
		{"POST", "/move", map[string]string{"path": "새 폴더", "to": "새 폴더/d"}, 400},
		{"POST", "/move", map[string]string{"path": "", "to": "d"}, 403},
		{"POST", "/move", map[string]string{"path": "../secret", "to": "d"}, 404},
		{"DELETE", "/delete", map[string]string{"path": ""}, 403},
		{"DELETE", "/delete", map[string]string{"path": "nothing"}, 404},
	} {
		if w := do(s, c.method, c.endpoint, "", c.q); w.Code != c.want {
			t.Errorf("%s %v = %d %s, want %d", c.endpoint, c.q, w.Code, w.Body, c.want)
		}
	}
	if there(base, "out") || !there(dir, "out") || !there(dir, "새 폴더", "c.txt") || !there(base, "secret") {
		t.Error("a change went to the wrong place")
	}
}

func TestDeleteGoesToTrash(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "d", "a.txt"), "a")
	s, err := New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	if w := do(s, "DELETE", "/delete", "", map[string]string{"path": "d"}); w.Code != 204 || there(dir, "d") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if !there(dir, ownTrash) {
		t.Log("the system has it")
		return
	}
	kept, _ := filepath.Glob(filepath.Join(dir, ownTrash, "*", "d", "a.txt"))
	if len(kept) != 1 {
		t.Errorf("kept %v", kept)
	}
	if w := do(s, "DELETE", "/delete", "", map[string]string{"path": ownTrash}); w.Code != 204 || there(dir, ownTrash) {
		t.Errorf("emptying the trash: %d", w.Code)
	}
}

func TestOldTrashCanBeEmptied(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, oldTrash, "2026", "a.txt"), "a")
	write(t, filepath.Join(dir, oldTrash+" 2", "a.txt"), "a")
	s, err := New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	if w := do(s, "DELETE", "/delete", "", map[string]string{"path": oldTrash}); w.Code != 204 || there(dir, oldTrash) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	if there(dir, ownTrash) || !there(dir, oldTrash+" 2") {
		t.Error("it went to the trash again")
	}
}

func TestUploadContinues(t *testing.T) {
	dir := t.TempDir()
	s, err := New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	q := map[string]string{"path": "문서/a", "size": "10", "modified": "1577934245000", "offset": "0"}
	if w := do(s, "POST", "/upload", "", q); !strings.Contains(w.Body.String(), `"offset":0`) {
		t.Fatal(w.Body)
	}
	if w := do(s, "PUT", "/upload", "01234", q); w.Code == 204 {
		t.Fatal("half a file was accepted")
	}
	if names, _ := os.ReadDir(filepath.Join(dir, "문서")); len(names) != 1 || !unfinished(names[0].Name()) {
		t.Fatalf("%v", names)
	}
	if w := get(t, s, "/list", "문서"); w.Body.String() != "[]\n" {
		t.Errorf("an unfinished file is shown: %s", w.Body)
	}
	if w := do(s, "PUT", "/upload", "56789", q); w.Code != 412 {
		t.Errorf("wrong offset: %d", w.Code)
	}
	q["offset"] = "5"
	if w := do(s, "PUT", "/upload", "56789", q); w.Code != 204 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "문서", "a"))
	st, _ := os.Stat(filepath.Join(dir, "문서", "a"))
	if string(b) != "0123456789" || !st.ModTime().Equal(time.UnixMilli(1577934245000)) {
		t.Errorf("%q %v", b, st.ModTime())
	}
	if w := do(s, "POST", "/upload", "", q); w.Code != 409 {
		t.Errorf("an existing file: %d", w.Code)
	}
	q["exists"] = Skip
	if w := do(s, "POST", "/upload", "", q); !strings.Contains(w.Body.String(), `"skipped":true`) {
		t.Errorf("skip: %s", w.Body)
	}
}

func TestNames(t *testing.T) {
	for in, want := range map[string]string{
		"\u1112\u1161\u11ab\u1100\u1173\u11af.txt": "한글.txt",
		"\u1100\u1161\u1102\u1161":                 "가나",
		"가\u11a8":                                  "각",
		"a/b: c?":                                  "a/b_ c_",
		"끝. ":                                      "끝_",
	} {
		if got := storable(in, "windows"); got != want {
			t.Errorf("%q = %q, want %q", in, got, want)
		}
	}
	if got := storable("a: b?", "linux"); got != "a: b?" {
		t.Errorf("changed a name that is fine: %q", got)
	}
}
