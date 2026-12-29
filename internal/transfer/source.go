package transfer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Moulru/files-manager/internal/share"
)

// source is the computer that files are copied from.
type source interface {
	tree(ctx context.Context, folder, path string) ([]share.Item, error)
	open(ctx context.Context, folder, path string, it share.Item, offset int64) (io.ReadCloser, error)
	trash(ctx context.Context, folder, path string) error
}

// errChanged means that a file is no longer the one that was listed.
var errChanged = errors.New("the file changed while it was copied")

// local copies between folders of this computer.
type local struct{ *share.Share }

func (l local) tree(_ context.Context, folder, path string) ([]share.Item, error) {
	return l.Tree(folder, path)
}

func (l local) open(_ context.Context, folder, path string, it share.Item, offset int64) (io.ReadCloser, error) {
	f, err := l.Open(folder, path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err == nil && (st.Size() != it.Size || !st.ModTime().Equal(it.Modified)) {
		err = errChanged
	}
	if err == nil {
		_, err = f.Seek(offset, io.SeekStart)
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func (l local) trash(_ context.Context, folder, path string) error { return l.Trash(folder, path) }

// remote copies from another computer, which runs the same program.
type remote struct {
	client *http.Client
	url    string
}

// statusError is an answer other than success.
type statusError int

func (e statusError) Error() string { return fmt.Sprintf("the other computer answered %d", int(e)) }

// errAway means that the other computer can't be reached now.
type errAway struct{ error }

func (r remote) ask(ctx context.Context, method, endpoint, folder, path string, header http.Header) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, r.url+endpoint+"?"+url.Values{"folder": {folder}, "path": {path}}.Encode(), nil)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	res, err := r.client.Do(req)
	if err != nil {
		return nil, errAway{err}
	}
	if res.StatusCode >= 300 {
		res.Body.Close()
		// Tailscale answers for a program that isn't running.
		if res.StatusCode >= 502 && res.StatusCode <= 504 {
			return nil, errAway{statusError(res.StatusCode)}
		}
		return nil, statusError(res.StatusCode)
	}
	return res, nil
}

func (r remote) tree(ctx context.Context, folder, path string) (items []share.Item, err error) {
	res, err := r.ask(ctx, "GET", "/api/tree", folder, path, nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if err := json.NewDecoder(res.Body).Decode(&items); err != nil {
		return nil, errAway{err}
	}
	return items, nil
}

func (r remote) open(ctx context.Context, folder, path string, it share.Item, offset int64) (io.ReadCloser, error) {
	h := http.Header{}
	if offset > 0 {
		h.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	res, err := r.ask(ctx, "GET", "/api/file", folder, path, h)
	if err != nil {
		if errors.Is(err, statusError(http.StatusRequestedRangeNotSatisfiable)) {
			err = errChanged
		}
		return nil, err
	}
	modified, _ := http.ParseTime(res.Header.Get("Last-Modified"))
	same := modified.Equal(it.Modified.Truncate(time.Second)) || it.Modified.Unix() <= 0
	if offset > 0 {
		same = same && res.StatusCode == http.StatusPartialContent &&
			strings.HasSuffix(res.Header.Get("Content-Range"), fmt.Sprintf("/%d", it.Size))
	} else {
		same = same && res.ContentLength == it.Size
	}
	if !same {
		res.Body.Close()
		return nil, errChanged
	}
	return res.Body, nil
}

func (r remote) trash(ctx context.Context, folder, path string) error {
	res, err := r.ask(ctx, "DELETE", "/api/file", folder, path, nil)
	if err == nil {
		res.Body.Close()
	}
	return err
}
