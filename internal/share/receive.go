package share

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// What to do when a received file is there already. The default is to fail.
const (
	Replace = "replace"
	Skip    = "skip"
)

// ErrSkipped means that the file was there already, and stays as it is.
var ErrSkipped = errors.New("skipped")

const unfinishedEnd = ".files-manager-part"

func unfinished(name string) bool { return strings.HasSuffix(name, unfinishedEnd) }

// Received returns the name that a received file gets on this computer.
func Received(name string) string { return storable(name, runtime.GOOS) }

// Incoming is a file that is being received. It has another name until it is
// complete, and continues where it stopped when the same file is sent again.
type Incoming struct {
	Offset int64 // how much is there

	share      *Share
	key        string
	root       *os.Root
	file       *os.File
	name, part string
	size       int64
	modified   time.Time
	replace    bool
}

// Receive starts or continues a file. If an earlier attempt still hangs, this one takes over.
func (s *Share) Receive(folder, name string, size int64, modified time.Time, ifExists string) (*Incoming, error) {
	root, name, err := s.open(folder, Received(name))
	if err != nil {
		return nil, err
	}
	in, err := s.receive(root, name, size, modified, ifExists)
	if err != nil {
		root.Close()
	}
	return in, err
}

func (s *Share) receive(root *os.Root, name string, size int64, modified time.Time, ifExists string) (*Incoming, error) {
	if name == "." || size < 0 || unfinished(name) {
		return nil, ErrName
	}
	st, err := root.Lstat(name)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, err
	case ifExists == Skip:
		return nil, ErrSkipped
	case ifExists != Replace || !st.Mode().IsRegular():
		return nil, fs.ErrExist
	}
	dir := filepath.Dir(name)
	if err := root.MkdirAll(dir, 0o777); err != nil {
		return nil, err
	}
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\n%d\n%d", filepath.Base(name), size, modified.Unix()))
	in := &Incoming{share: s, root: root, name: name, size: size, modified: modified, replace: ifExists == Replace,
		part: filepath.Join(dir, "."+hex.EncodeToString(sum[:8])+unfinishedEnd)}
	in.key = filepath.Join(root.Name(), in.part)

	s.mu.Lock()
	defer s.mu.Unlock()
	if old := s.incoming[in.key]; old != nil {
		old.file.Close()
	}
	if in.file, err = root.OpenFile(in.part, os.O_CREATE|os.O_RDWR, 0o666); err != nil {
		return nil, err
	}
	in.Offset, err = in.file.Seek(0, io.SeekEnd)
	if err == nil && in.Offset > size {
		in.Offset = 0
		if err = in.file.Truncate(0); err == nil {
			_, err = in.file.Seek(0, io.SeekStart)
		}
	}
	if err != nil {
		in.file.Close()
		return nil, err
	}
	s.incoming[in.key] = in
	return in, nil
}

// Write adds to the end of the file.
func (in *Incoming) Write(b []byte) (int, error) {
	if in.Offset+int64(len(b)) > in.size {
		return 0, errors.New("the file is longer than announced")
	}
	n, err := in.file.Write(b)
	in.Offset += int64(n)
	return n, err
}

// Commit gives the complete file its name.
func (in *Incoming) Commit() error {
	in.share.mu.Lock()
	defer in.share.mu.Unlock()
	if in.share.incoming[in.key] != in {
		return errors.New("another transfer took over")
	}
	if in.Offset != in.size {
		return io.ErrUnexpectedEOF
	}
	// Some systems report a full disk only now.
	if err := in.file.Close(); err != nil {
		return err
	}
	if in.modified.Unix() > 0 {
		_ = in.root.Chtimes(in.part, in.modified, in.modified) // not every drive can
	}
	if !in.replace {
		if there, err := exists(in.root, in.name); err != nil {
			return err
		} else if there {
			return fs.ErrExist
		}
	}
	return in.root.Rename(in.part, in.name)
}

// Close keeps an unfinished file, so that it can continue later.
func (in *Incoming) Close() {
	in.release()
	in.root.Close()
}

// Discard removes an unfinished file.
func (in *Incoming) Discard() {
	if in.release() {
		_ = in.root.Remove(in.part)
	}
	in.root.Close()
}

func (in *Incoming) release() bool {
	in.share.mu.Lock()
	defer in.share.mu.Unlock()
	in.file.Close()
	if in.share.incoming[in.key] != in {
		return false
	}
	delete(in.share.incoming, in.key)
	return true
}

// Upload receives a file from the page. POST tells how much is there already,
// PUT sends the rest and DELETE gives up.
func (s *Share) Upload(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	size, err1 := strconv.ParseInt(q.Get("size"), 10, 64)
	modified, err2 := strconv.ParseInt(q.Get("modified"), 10, 64) // milliseconds
	if err1 != nil || err2 != nil {
		http.Error(w, "size and modified are needed", http.StatusBadRequest)
		return
	}
	folder, name := place(r)
	in, err := s.Receive(folder, name, size, time.UnixMilli(modified), q.Get("exists"))
	answer := func(offset int64, skipped bool) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"offset": offset, "skipped": skipped})
	}
	if errors.Is(err, ErrSkipped) {
		answer(size, true)
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	switch r.Method {
	case http.MethodDelete:
		in.Discard()
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodPost:
		answer(in.Offset, false)
	case http.MethodPut:
		if q.Get("offset") != strconv.FormatInt(in.Offset, 10) {
			http.Error(w, "ask for the offset again", http.StatusPreconditionFailed)
			break
		}
		if _, err = io.Copy(in, r.Body); err == nil {
			err = in.Commit()
		}
		done(w, err)
	}
	in.Close()
}
