// Package transfer copies files to this computer. The computer that gets the
// files does the work, straight from the one that has them, so the page that
// asked for it may be closed.
package transfer

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/Moulru/files-manager/internal/share"
)

// Request asks to copy or move files to this computer.
type Request struct {
	From       string `json:"from"` // address of the computer that has the files
	FromFolder string `json:"fromFolder"`
	Items      []Pair `json:"items"`
	Folder     string `json:"folder"`
	Exists     string `json:"exists"` // see share.Receive
	Move       bool   `json:"move"`
}

// Pair is where a file or folder is, and where it goes.
type Pair struct {
	Path string `json:"path"`
	To   string `json:"to"`
}

// States of a job. A waiting job continues once the other computer is back.
const (
	Running = "running"
	Waiting = "waiting"
	Done    = "done"
	Failed  = "failed"
)

// Job is what the page shows of a request.
type Job struct {
	ID     string `json:"id"`
	From   string `json:"from"` // "" for this computer
	Name   string `json:"name"` // of the first file or folder
	Count  int    `json:"count"`
	Move   bool   `json:"move"`
	State  string `json:"state"`
	Error  string `json:"error,omitempty"`
	Failed int    `json:"failed"` // files
	Bytes  int64  `json:"bytes"`
	Total  int64  `json:"total"`
}

type job struct {
	Job
	request Request
	resumed bool // some of the files may be there already
	cancel  context.CancelFunc
	skipped bool
}

type saved struct {
	ID      string  `json:"id"`
	Request Request `json:"request"`
}

func newJob(id string, r Request) *job {
	return &job{request: r, Job: Job{ID: id, From: r.From, Name: path.Base(r.Items[0].To), Count: len(r.Items), Move: r.Move}}
}

// Manager runs the jobs of this computer.
type Manager struct {
	share  *share.Share
	client *http.Client
	file   string // remembers unfinished jobs across restarts

	mu      sync.Mutex
	jobs    []*job
	changed chan struct{} // closed at the next change
}

const (
	parallel = 4
	stalled  = 30 * time.Second // without a byte
	keepDone = 20 * time.Second
	lastWait = 30 * time.Second
)

// tick limits how often the page hears of progress. Tests shorten the wait.
var (
	tick      = 500 * time.Millisecond
	firstWait = 2 * time.Second
)

// NewClient returns the client that reaches the other computers.
func NewClient() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil // the way there is Tailscale
	t.DisableCompression = true
	t.ResponseHeaderTimeout = stalled
	return &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// New returns a Manager, and continues the jobs that file remembers.
func New(s *share.Share, client *http.Client, file string) *Manager {
	m := &Manager{share: s, client: client, file: file, changed: make(chan struct{})}
	if b, err := os.ReadFile(file); err == nil {
		var open []saved
		if err := json.Unmarshal(b, &open); err != nil {
			log.Printf("%s: %v", file, err)
		}
		for _, o := range open {
			j := newJob(o.ID, o.Request)
			j.resumed = true
			m.start(j)
		}
	}
	return m
}

// Jobs returns the current jobs, and a channel that closes when they change.
func (m *Manager) Jobs() ([]Job, <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Job, len(m.jobs))
	for i, j := range m.jobs {
		out[i] = j.Job
	}
	return out, m.changed
}

// update changes a job and tells everyone.
func (m *Manager) update(f func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	f()
	close(m.changed)
	m.changed = make(chan struct{})
}

// Start begins a job. The caller has checked that From is an own computer, and
// leaves it empty for this one.
func (m *Manager) Start(r Request) error {
	if len(r.Items) == 0 {
		return share.ErrName
	}
	for _, it := range r.Items {
		if r.From != "" {
			break
		}
		from, to := m.share.Locate(r.FromFolder, it.Path), m.share.Locate(r.Folder, it.To)
		if from == "" || to == "" {
			return fs.ErrNotExist
		}
		// A folder can't go into itself, and a file can't replace itself.
		if rel, err := filepath.Rel(from, to); err == nil && filepath.IsLocal(rel) {
			return share.ErrName
		}
	}
	m.start(newJob(rand.Text(), r))
	m.save()
	return nil
}

func (m *Manager) start(j *job) {
	ctx, cancel := context.WithCancel(context.Background())
	m.update(func() {
		j.cancel, j.State, j.Error, j.Bytes, j.Total, j.Failed, j.skipped = cancel, Running, "", 0, 0, 0, false
		if !slices.Contains(m.jobs, j) {
			m.jobs = append(m.jobs, j)
		}
	})
	go m.run(ctx, j)
}

// Retry starts a failed job again. Files that are complete stay as they are.
func (m *Manager) Retry(id string) error {
	j := m.find(id)
	if j == nil {
		return fs.ErrNotExist
	}
	m.mu.Lock()
	failed := j.State == Failed
	if failed {
		j.State, j.resumed = Running, true
	}
	m.mu.Unlock()
	if failed {
		m.start(j)
	}
	return nil
}

// Remove cancels a job, or clears a finished one.
func (m *Manager) Remove(id string) {
	j := m.find(id)
	if j == nil {
		return
	}
	m.update(func() {
		j.cancel()
		m.jobs = slices.DeleteFunc(m.jobs, func(o *job) bool { return o == j })
	})
	m.save()
}

func (m *Manager) find(id string) *job {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := slices.IndexFunc(m.jobs, func(j *job) bool { return j.ID == id }); i >= 0 {
		return m.jobs[i]
	}
	return nil
}

func (m *Manager) save() {
	m.mu.Lock()
	defer m.mu.Unlock()
	open := []saved{}
	for _, j := range m.jobs {
		if j.State != Done {
			open = append(open, saved{j.ID, j.request})
		}
	}
	b, err := json.Marshal(open)
	if err == nil {
		err = os.WriteFile(m.file, b, 0o600)
	}
	if err != nil {
		log.Print(err)
	}
}

type task struct {
	from, to string
	item     share.Item
}

func (m *Manager) run(ctx context.Context, j *job) {
	stop := make(chan struct{})
	go func() {
		t := time.NewTicker(tick)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-t.C:
				m.update(func() {})
			}
		}
	}()
	err := m.copyAll(ctx, j)
	close(stop)
	if ctx.Err() != nil {
		return // removed
	}
	m.update(func() {
		j.State = Done
		if err != nil {
			j.State, j.Error = Failed, reason(err)
		}
	})
	m.save()
	if err == nil {
		time.AfterFunc(keepDone, func() { m.Remove(j.ID) })
	}
}

func (m *Manager) copyAll(ctx context.Context, j *job) error {
	r := j.request
	var src source = local{m.share}
	if r.From != "" {
		src = remote{m.client, r.From}
	}
	var tasks []task
	var failure error
	fail := func(err error) {
		if err == nil || ctx.Err() != nil {
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		j.Failed++
		if failure == nil {
			failure = err
		}
	}
	for _, p := range r.Items {
		var items []share.Item
		err := m.persist(ctx, j, func() (err error) {
			items, err = src.tree(ctx, r.FromFolder, p.Path)
			return err
		})
		if err == nil && r.Exists == "" && !j.resumed {
			var there bool
			if there, err = m.share.Exists(r.Folder, p.To); there {
				err = fs.ErrExist
			}
		}
		if err != nil {
			fail(err)
			continue
		}
		for _, it := range items {
			t := task{path.Join(p.Path, it.Path), path.Join(p.To, it.Path), it}
			switch {
			case it.Failed:
				fail(fs.ErrPermission)
			case it.Dir:
				fail(m.share.MakeFolders(r.Folder, t.to))
			default:
				tasks = append(tasks, t)
				m.mu.Lock()
				j.Total += it.Size
				m.mu.Unlock()
			}
		}
	}

	next := make(chan task)
	var workers sync.WaitGroup
	for range parallel {
		workers.Go(func() {
			for t := range next {
				fail(m.copyFile(ctx, j, src, t))
			}
		})
	}
	for _, t := range tasks {
		next <- t
	}
	close(next)
	workers.Wait()

	m.mu.Lock()
	complete := failure == nil && !j.skipped
	m.mu.Unlock()
	if r.Move && complete {
		for _, p := range r.Items {
			err := m.persist(ctx, j, func() error { return src.trash(ctx, r.FromFolder, p.Path) })
			if !missing(err) {
				fail(err)
			}
		}
	}
	return failure
}

func missing(err error) bool {
	return errors.Is(err, fs.ErrNotExist) || errors.Is(err, statusError(http.StatusNotFound))
}

func (m *Manager) copyFile(ctx context.Context, j *job, src source, t task) error {
	var counted int64
	count := func(n int64) {
		m.mu.Lock()
		defer m.mu.Unlock()
		j.Bytes += n - counted
		counted = n
	}
	err := m.persist(ctx, j, func() error {
		if j.resumed && m.there(j.request.Folder, t) {
			return nil
		}
		in, err := m.share.Receive(j.request.Folder, t.to, t.item.Size, t.item.Modified, j.request.Exists)
		if errors.Is(err, share.ErrSkipped) {
			m.mu.Lock()
			j.skipped = true
			m.mu.Unlock()
			return nil
		}
		if err != nil {
			return err
		}
		count(in.Offset)
		if in.Offset < t.item.Size {
			err = m.fetch(ctx, j, src, t, in, count)
		}
		if err == nil {
			err = in.Commit()
		}
		if ctx.Err() != nil || err != nil && !away(err) {
			in.Discard()
		} else {
			in.Close()
		}
		return err
	})
	count(t.item.Size)
	return err
}

// there reports whether an earlier attempt completed the file.
func (m *Manager) there(folder string, t task) bool {
	f, err := m.share.Open(folder, share.Received(t.to))
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	// Some drives only keep even seconds.
	return err == nil && st.Mode().IsRegular() && st.Size() == t.item.Size && st.ModTime().Sub(t.item.Modified).Abs() <= 2*time.Second
}

func (m *Manager) fetch(ctx context.Context, j *job, src source, t task, in *share.Incoming, count func(int64)) error {
	// A computer that falls asleep doesn't end the connection.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	quiet := time.AfterFunc(stalled+5*time.Second, cancel)
	defer quiet.Stop()
	body, err := src.open(ctx, j.request.FromFolder, t.from, t.item, in.Offset)
	if err != nil {
		return err
	}
	defer body.Close()
	m.awake(j)
	buf := make([]byte, 256<<10)
	for {
		n, err := body.Read(buf)
		if n > 0 {
			quiet.Reset(stalled)
			if _, err := in.Write(buf[:n]); err != nil {
				return err
			}
			count(in.Offset)
		}
		if err == io.EOF {
			if in.Offset < t.item.Size {
				return errAway{io.ErrUnexpectedEOF}
			}
			return nil
		}
		if err != nil {
			return errAway{err}
		}
	}
}

func away(err error) bool {
	_, ok := errors.AsType[errAway](err)
	return ok
}

// awake shows that the other computer answers again.
func (m *Manager) awake(j *job) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.State == Waiting {
		j.State = Running
	}
}

// persist tries again for as long as the other computer is away.
func (m *Manager) persist(ctx context.Context, j *job, f func() error) error {
	wait := firstWait
	for {
		started := time.Now()
		err := f()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !away(err) {
			m.awake(j)
			return err
		}
		if time.Since(started) > time.Minute {
			wait = firstWait // it did work for a while
		}
		m.update(func() { j.State = Waiting })
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		wait = min(wait*2, lastWait)
	}
}

// reason names what went wrong, for the page to put into words.
func reason(err error) string {
	if errors.Is(err, errChanged) {
		return "changed"
	}
	status := share.Status(err)
	if code, ok := errors.AsType[statusError](err); ok {
		status = int(code)
	}
	switch status {
	case http.StatusNotFound:
		return "missing"
	case http.StatusConflict:
		return "exists"
	case http.StatusInsufficientStorage:
		return "full"
	case http.StatusLocked:
		return "in-use"
	}
	return "denied"
}
