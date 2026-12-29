package share

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Item is a file or folder below the one that was asked for.
type Item struct {
	Path     string    `json:"path"` // "" for the one that was asked for
	Dir      bool      `json:"dir"`
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
	Failed   bool      `json:"failed,omitempty"` // this computer may not read it
}

// Tree lists everything below a path. Links are left out, as they may lead in circles.
func (s *Share) Tree(folder, name string) ([]Item, error) {
	root, name, err := s.open(folder, name)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	base := filepath.ToSlash(name)
	if _, err := root.Stat(name); err != nil {
		return nil, err
	}
	var items []Item
	err = fs.WalkDir(root.FS(), base, func(p string, d fs.DirEntry, err error) error {
		rel := strings.TrimPrefix(strings.TrimPrefix(p, base), "/")
		if base == "." && p != "." {
			rel = p
		}
		if err != nil {
			if d == nil {
				return err
			}
			items = append(items, Item{Path: rel, Failed: true})
			return nil
		}
		st, err := d.Info()
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			items = append(items, Item{Path: rel, Failed: true})
			return nil
		}
		if rel != "" && (st.Mode()&fs.ModeSymlink != 0 || !servable(st) || unfinished(d.Name())) {
			return nil
		}
		it := Item{Path: rel, Dir: st.IsDir(), Modified: st.ModTime()}
		if !it.Dir {
			it.Size = st.Size()
		}
		items = append(items, it)
		return nil
	})
	return items, err
}

// ServeTree writes a Tree as JSON.
func (s *Share) ServeTree(w http.ResponseWriter, r *http.Request) {
	items, err := s.Tree(place(r))
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(items)
}

// Open opens a file to read.
func (s *Share) Open(folder, name string) (*os.File, error) {
	root, name, err := s.open(folder, name)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.Open(name)
}

// Locate returns the full path, to tell whether two places are the same.
func (s *Share) Locate(folder, name string) string {
	for _, f := range s.folders {
		if f.ID == folder {
			return filepath.Join(f.Path, clean(name))
		}
	}
	return ""
}

// Exists reports whether there is something at the path a received file would get.
func (s *Share) Exists(folder, name string) (bool, error) {
	root, name, err := s.open(folder, Received(name))
	if err != nil {
		return false, err
	}
	defer root.Close()
	return exists(root, name)
}

func exists(root *os.Root, name string) (bool, error) {
	_, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// MakeFolders creates a folder for received files, unless it is there already.
func (s *Share) MakeFolders(folder, name string) error {
	root, name, err := s.open(folder, Received(name))
	if err != nil {
		return err
	}
	defer root.Close()
	return root.MkdirAll(name, 0o777)
}

// NewFolder creates a folder that isn't there yet.
func (s *Share) NewFolder(w http.ResponseWriter, r *http.Request) {
	root, name, err := s.open(place(r))
	if err != nil {
		fail(w, err)
		return
	}
	defer root.Close()
	if err = checkName(filepath.Base(name)); err == nil {
		err = root.Mkdir(name, 0o777)
	}
	done(w, err)
}

// Move renames a file or folder, or moves it within its shared folder.
func (s *Share) Move(w http.ResponseWriter, r *http.Request) {
	root, from, err := s.open(place(r))
	if err != nil {
		fail(w, err)
		return
	}
	defer root.Close()
	done(w, move(root, from, clean(r.URL.Query().Get("to"))))
}

func move(root *os.Root, from, to string) error {
	if from == "." {
		return fs.ErrPermission
	}
	if err := checkName(filepath.Base(to)); err != nil {
		return err
	}
	st, err := root.Lstat(from)
	if err != nil {
		return err
	}
	if strings.HasPrefix(to, from+string(filepath.Separator)) {
		return ErrName // a folder can't go into itself
	}
	// The same file is there when only the case of its name changes.
	if there, err := root.Lstat(to); err == nil && !os.SameFile(st, there) {
		return fs.ErrExist
	}
	return root.Rename(from, to)
}

// ownTrash holds deleted files where the system has no trash, as on a NAS.
// Deleting something in it is final.
const (
	ownTrash = "휴지통 (Meshed Potato FS)"
	oldTrash = "휴지통 (Files Manager)" // up to 0.4.0
)

// Delete moves a file or folder to the trash.
func (s *Share) Delete(w http.ResponseWriter, r *http.Request) {
	folder, name := place(r)
	done(w, s.Trash(folder, name))
}

// Trash moves a file or folder to the trash of this computer.
func (s *Share) Trash(folder, name string) error {
	root, name, err := s.open(folder, name)
	if err != nil {
		return err
	}
	defer root.Close()
	if name == "." {
		return fs.ErrPermission
	}
	if _, err := root.Lstat(name); err != nil {
		return err
	}
	// Checks that no link on the way leads outside.
	if _, err := root.Stat(filepath.Dir(name)); err != nil {
		return err
	}
	if top, _, _ := strings.Cut(name, string(filepath.Separator)); top == ownTrash || top == oldTrash {
		return root.RemoveAll(name)
	}
	if err := systemTrash(filepath.Join(root.Name(), name)); err == nil {
		if there, err := exists(root, name); err == nil && !there {
			return nil
		}
	}
	for i := 0; i < 100; i++ {
		dir := path.Join(ownTrash, time.Now().Format("2006-01-02 15.04.05"))
		if i > 0 {
			dir += fmt.Sprintf(" (%d)", i)
		}
		to := filepath.Join(filepath.FromSlash(dir), filepath.Base(name))
		if there, _ := exists(root, to); there {
			continue
		}
		if err := root.MkdirAll(filepath.Dir(to), 0o777); err != nil {
			return err
		}
		return root.Rename(name, to)
	}
	return fs.ErrExist
}

func done(w http.ResponseWriter, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
