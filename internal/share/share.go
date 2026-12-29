// Package share reads and changes files, only inside an explicit list of folders.
package share

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Folder is one shared folder.
type Folder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

// Entry is one row of a folder listing.
type Entry struct {
	Name     string    `json:"name"`
	Dir      bool      `json:"dir"`
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
}

// Share exposes folders over HTTP. All paths are resolved with os.Root, so
// neither ".." nor a symlink can reach outside a shared folder.
type Share struct {
	folders  []Folder
	mu       sync.Mutex
	incoming map[string]*Incoming // by the full path of the unfinished file
}

// New checks that every path is a folder and returns a Share for them.
func New(paths []string) (*Share, error) {
	if len(paths) == 0 {
		return nil, errors.New("at least one shared folder is required")
	}
	s := &Share{incoming: map[string]*Incoming{}}
	seen := map[string]bool{}
	for _, p := range paths {
		abs, err := filepath.Abs(p)
		if err != nil {
			return nil, err
		}
		st, err := os.Stat(abs)
		if err != nil {
			return nil, err
		}
		if !st.IsDir() {
			return nil, fmt.Errorf("%s is not a folder", abs)
		}
		sum := sha256.Sum256([]byte(abs))
		id := hex.EncodeToString(sum[:6])
		if seen[id] {
			continue
		}
		seen[id] = true
		name := filepath.Base(abs)
		if name == string(filepath.Separator) {
			name = abs
		}
		s.folders = append(s.folders, Folder{ID: id, Name: name, Path: abs})
	}
	return s, nil
}

// Folders returns the shared folders.
func (s *Share) Folders() []Folder { return s.folders }

// open returns the folder, and the name to use in it. The caller closes the folder.
func (s *Share) open(folder, name string) (*os.Root, string, error) {
	for _, f := range s.folders {
		if f.ID == folder {
			root, err := os.OpenRoot(f.Path)
			return root, clean(name), err
		}
	}
	return nil, "", fs.ErrNotExist
}

func clean(name string) string {
	if rel := path.Clean("/" + name)[1:]; rel != "" {
		return filepath.FromSlash(rel)
	}
	return "."
}

func place(r *http.Request) (folder, name string) {
	q := r.URL.Query()
	return q.Get("folder"), q.Get("path")
}

// List writes the entries of a folder as JSON.
func (s *Share) List(w http.ResponseWriter, r *http.Request) {
	root, name, err := s.open(place(r))
	if err != nil {
		fail(w, err)
		return
	}
	defer root.Close()
	dir, err := root.Open(name)
	if err != nil {
		fail(w, err)
		return
	}
	defer dir.Close()
	items, err := dir.ReadDir(-1)
	if err != nil {
		fail(w, err)
		return
	}
	entries := make([]Entry, 0, len(items))
	for _, it := range items {
		if unfinished(it.Name()) {
			continue
		}
		st, err := it.Info()
		if err == nil && st.Mode()&fs.ModeSymlink != 0 {
			st, err = root.Stat(filepath.Join(name, it.Name()))
		}
		// Entries that vanished, or links that lead outside the share, can't be opened.
		if err != nil || !servable(st) {
			continue
		}
		e := Entry{Name: it.Name(), Dir: st.IsDir(), Modified: st.ModTime()}
		if !e.Dir {
			e.Size = st.Size()
		}
		entries = append(entries, e)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(entries)
}

// File sends a file, always as a download. Showing it would let an HTML file
// act as the page that manages the files.
func (s *Share) File(w http.ResponseWriter, r *http.Request) {
	folder, name := place(r)
	s.send(w, r, folder, name, "application/octet-stream")
}

// Address sends the file that the path itself names, for players and other
// programs. They go by the ending of an address, and by the type.
func (s *Share) Address(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("path")
	kind := mime.TypeByExtension(path.Ext(name))
	if !strings.HasPrefix(kind, "video/") && !strings.HasPrefix(kind, "audio/") {
		kind = "application/octet-stream"
	}
	s.send(w, r, r.PathValue("folder"), name, kind)
}

func (s *Share) send(w http.ResponseWriter, r *http.Request, folder, name, kind string) {
	root, name, err := s.open(folder, name)
	if err != nil {
		fail(w, err)
		return
	}
	defer root.Close()
	// Stat first: opening a named pipe would block.
	st, err := root.Stat(name)
	if err != nil {
		fail(w, err)
		return
	}
	if st.IsDir() || !servable(st) {
		http.Error(w, "not a file", http.StatusBadRequest)
		return
	}
	f, err := root.Open(name)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(compose(filepath.Base(name))))
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func servable(st fs.FileInfo) bool {
	return st.Mode()&(fs.ModeNamedPipe|fs.ModeSocket|fs.ModeDevice|fs.ModeCharDevice) == 0
}

func fail(w http.ResponseWriter, err error) {
	http.Error(w, err.Error(), Status(err))
}

// Status returns the HTTP status that tells the page what went wrong.
func Status(err error) int {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return http.StatusNotFound
	case errors.Is(err, fs.ErrExist):
		return http.StatusConflict
	case errors.Is(err, ErrName):
		return http.StatusBadRequest
	case errors.Is(err, errDiskFull):
		return http.StatusInsufficientStorage
	case errors.Is(err, errInUse):
		return http.StatusLocked
	default:
		// Covers OS permissions and paths that os.Root refuses.
		return http.StatusForbidden
	}
}
