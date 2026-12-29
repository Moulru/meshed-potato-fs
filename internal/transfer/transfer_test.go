package transfer

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Moulru/files-manager/internal/share"
)

func init() { tick, firstWait = 5*time.Millisecond, 5*time.Millisecond }

var old = time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)

func write(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(name, old, old); err != nil {
		t.Fatal(err)
	}
}

func files(t *testing.T, dir string) (names []string) {
	t.Helper()
	filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			t.Fatal(err)
		}
		if !d.IsDir() {
			rel, _ := filepath.Rel(dir, p)
			names = append(names, filepath.ToSlash(rel))
		}
		return nil
	})
	return names
}

type pc struct {
	*share.Share
	dir, id string
}

func newPC(t *testing.T) pc {
	dir := t.TempDir()
	s, err := share.New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	return pc{s, dir, s.Folders()[0].ID}
}

// serve stands for the other computer. break, if set, may spoil an answer.
func (p pc) serve(t *testing.T, spoil func(http.ResponseWriter, *http.Request) bool) string {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/tree", p.ServeTree)
	mux.HandleFunc("GET /api/file", p.File)
	mux.HandleFunc("DELETE /api/file", p.Delete)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if spoil == nil || !spoil(w, r) {
			mux.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func wait(t *testing.T, m *Manager, state string) Job {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		jobs, changed := m.Jobs()
		if len(jobs) == 1 && jobs[0].State == state {
			return jobs[0]
		}
		select {
		case <-changed:
		case <-timeout:
			t.Fatalf("not %s: %+v", state, jobs)
		}
	}
}

func manager(t *testing.T, to pc) *Manager {
	m := New(to.Share, NewClient(), filepath.Join(t.TempDir(), "jobs.json"))
	t.Cleanup(func() {
		for jobs, _ := m.Jobs(); len(jobs) > 0; jobs, _ = m.Jobs() {
			m.Remove(jobs[0].ID)
		}
	})
	return m
}

func TestCopyFolderBetweenComputers(t *testing.T) {
	a, b := newPC(t), newPC(t)
	write(t, filepath.Join(a.dir, "사진", "1.txt"), "one")
	write(t, filepath.Join(a.dir, "사진", "깊은 곳", "2.txt"), "")
	if err := os.Mkdir(filepath.Join(a.dir, "사진", "빈 폴더"), 0o755); err != nil {
		t.Fatal(err)
	}
	m := manager(t, b)
	if err := m.Start(Request{From: a.serve(t, nil), FromFolder: a.id, Items: []Pair{{"사진", "받은 것/사진"}}, Folder: b.id}); err != nil {
		t.Fatal(err)
	}
	if j := wait(t, m, Done); j.Bytes != 3 || j.Total != 3 {
		t.Errorf("progress %d/%d", j.Bytes, j.Total)
	}
	if got := files(t, b.dir); !slices.Equal(got, []string{"받은 것/사진/1.txt", "받은 것/사진/깊은 곳/2.txt"}) {
		t.Errorf("got %q", got)
	}
	if st, err := os.Stat(filepath.Join(b.dir, "받은 것", "사진", "1.txt")); err != nil || !st.ModTime().Equal(old) {
		t.Errorf("the date was lost: %v %v", st, err)
	}
	if st, err := os.Stat(filepath.Join(b.dir, "받은 것", "사진", "빈 폴더")); err != nil || !st.IsDir() {
		t.Errorf("the empty folder was lost: %v", err)
	}
	if len(files(t, a.dir)) != 2 {
		t.Error("the originals changed")
	}
}

func TestContinuesAfterTheOtherComputerWasAway(t *testing.T) {
	a, b := newPC(t), newPC(t)
	content := strings.Repeat("0123456789", 100_000)
	write(t, filepath.Join(a.dir, "big"), content)
	var asked atomic.Int32
	var ranges []string
	m := manager(t, b)
	err := m.Start(Request{From: a.serve(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/api/file" {
			return false
		}
		ranges = append(ranges, r.Header.Get("Range"))
		switch asked.Add(1) {
		case 1: // breaks off halfway
			w.Header().Set("Last-Modified", old.Format(http.TimeFormat))
			w.Header().Set("Content-Length", "1000000")
			w.Write([]byte(content[:400_000]))
			w.(http.Flusher).Flush()
			panic(http.ErrAbortHandler)
		case 2: // the program is off, but Tailscale answers
			w.WriteHeader(502)
			return true
		}
		return false
	}), FromFolder: a.id, Items: []Pair{{"big", "big"}}, Folder: b.id})
	if err != nil {
		t.Fatal(err)
	}
	wait(t, m, Done)
	if got, _ := os.ReadFile(filepath.Join(b.dir, "big")); string(got) != content {
		t.Errorf("got %d bytes", len(got))
	}
	if len(ranges) != 3 || !strings.HasPrefix(ranges[2], "bytes=") || ranges[2] == "bytes=0-" {
		t.Errorf("it started over: %q", ranges)
	}
	if got := files(t, b.dir); len(got) != 1 {
		t.Errorf("left behind: %q", got)
	}
}

func TestFileThatExists(t *testing.T) {
	for _, c := range []struct{ exists, state, want string }{
		{"", Failed, "theirs"},
		{share.Skip, Done, "theirs"},
		{share.Replace, Done, "mine"},
	} {
		a, b := newPC(t), newPC(t)
		write(t, filepath.Join(a.dir, "f"), "mine")
		write(t, filepath.Join(b.dir, "f"), "theirs")
		m := manager(t, b)
		if err := m.Start(Request{From: a.serve(t, nil), FromFolder: a.id, Items: []Pair{{"f", "f"}}, Folder: b.id, Exists: c.exists, Move: true}); err != nil {
			t.Fatal(err)
		}
		wait(t, m, c.state)
		if got, _ := os.ReadFile(filepath.Join(b.dir, "f")); string(got) != c.want {
			t.Errorf("%q: got %q", c.exists, got)
		}
		_, err := os.Stat(filepath.Join(a.dir, "f"))
		if gone := os.IsNotExist(err); gone != (c.want == "mine") {
			t.Errorf("%q: original gone = %v", c.exists, gone)
		}
	}
}

func TestContinuesAfterRestart(t *testing.T) {
	a, b := newPC(t), newPC(t)
	write(t, filepath.Join(a.dir, "d", "1"), "one")
	write(t, filepath.Join(a.dir, "d", "2"), "two")
	write(t, filepath.Join(b.dir, "d", "1"), "one") // complete before the restart
	file := filepath.Join(t.TempDir(), "jobs.json")
	job := `[{"id":"x","request":{"from":"` + a.serve(t, nil) + `","fromFolder":"` + a.id + `","items":[{"path":"d","to":"d"}],"folder":"` + b.id + `"}}]`
	if err := os.WriteFile(file, []byte(job), 0o600); err != nil {
		t.Fatal(err)
	}
	m := New(b.Share, NewClient(), file)
	wait(t, m, Done)
	if got := files(t, b.dir); !slices.Equal(got, []string{"d/1", "d/2"}) {
		t.Errorf("got %q", got)
	}
	m.Remove("x")
	if left, _ := os.ReadFile(file); string(left) != "[]" {
		t.Errorf("still remembered: %s", left)
	}
}

func TestCancelLeavesNothing(t *testing.T) {
	a, b := newPC(t), newPC(t)
	write(t, filepath.Join(a.dir, "f"), "0123456789")
	reached := make(chan bool, 1)
	m := manager(t, b)
	m.Start(Request{From: a.serve(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/api/file" {
			return false
		}
		w.Header().Set("Last-Modified", old.Format(http.TimeFormat))
		w.Header().Set("Content-Length", "10")
		w.Write([]byte("01234"))
		w.(http.Flusher).Flush()
		reached <- true
		<-r.Context().Done()
		return true
	}), FromFolder: a.id, Items: []Pair{{"f", "f"}}, Folder: b.id})
	<-reached
	jobs, _ := m.Jobs()
	m.Remove(jobs[0].ID)
	for range 100 {
		if len(files(t, b.dir)) == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Errorf("left behind: %q", files(t, b.dir))
}

func TestCopyOnOneComputer(t *testing.T) {
	a := newPC(t)
	write(t, filepath.Join(a.dir, "d", "f"), "x")
	m := manager(t, a)
	if err := m.Start(Request{FromFolder: a.id, Items: []Pair{{"d", "d/inside"}}, Folder: a.id}); err == nil {
		t.Error("a folder went into itself")
	}
	if err := m.Start(Request{FromFolder: a.id, Items: []Pair{{"d/f", "d/f"}}, Folder: a.id, Exists: share.Replace, Move: true}); err == nil {
		t.Error("a file replaced itself")
	}
	if err := m.Start(Request{FromFolder: a.id, Items: []Pair{{"d", "d (1)"}}, Folder: a.id}); err != nil {
		t.Fatal(err)
	}
	wait(t, m, Done)
	if got := files(t, a.dir); !slices.Equal(got, []string{"d/f", "d (1)/f"}) {
		t.Errorf("got %q", got)
	}
}
