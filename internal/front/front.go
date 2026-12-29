// Package front gives all of the owner's computers one shared address, such as
// files.example.ts.net, that opens whichever of them is on.
//
// The address belongs to a device of its own in the owner's Tailscale account.
// Its key is approved once, on one computer. The others get a copy, and one
// computer at a time holds the address: two at once would cut each other off.
// When the holder goes away, the next one takes over within seconds.
package front

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Moulru/files-manager/internal/tailnet"
)

const (
	checkEvery  = 5 * time.Second
	askFor      = 4 * time.Second
	restAfter   = time.Minute      // a failed start, so that another computer gets its turn
	approveFor  = 10 * time.Minute // to approve a new address
	maxKeyBytes = 1 << 20
)

// Key is the identity behind the address. Whoever has it can answer there.
type Key struct {
	ID    string            `json:"id"`  // older ones sort first
	Rev   int               `json:"rev"` // grows whenever Files change
	Host  string            `json:"host"`
	Files map[string][]byte `json:"files"`
}

// State is what the computers tell each other.
type State struct {
	ID      string `json:"id"`
	Rev     int    `json:"rev"`
	Term    int    `json:"term"` // grows with every takeover
	Holding bool   `json:"holding"`
	Up      bool   `json:"up"`   // it works
	Link    string `json:"link"` // it has to be approved again
}

// View is what the page shows.
type View struct {
	State   string `json:"state"` // off, starting, asking or on
	URL     string `json:"url"`
	Link    string `json:"link"` // to approve the address
	Problem string `json:"problem"`
}

// Session is the address while this computer holds it.
type Session struct {
	Host, Owner string
	Lost        <-chan struct{} // closes when it has to be approved again
	Close       func()
}

// Open puts h on the address whose key is in dir, or on a new one if dir is
// empty. It returns once the address works, and calls link if the owner has to
// approve it first.
type Open func(ctx context.Context, dir string, h http.Handler, link func(string)) (*Session, error)

// Config configures a Manager.
type Config struct {
	Dir     string // for the key
	Port    int
	Network func() (tailnet.Network, error)
	Client  *http.Client
	Open    Open
}

// Manager takes and leaves the address.
type Manager struct {
	Config
	handler http.Handler
	poke    chan struct{}

	mu      sync.Mutex
	saved   saved
	wanted  bool // the owner asked for a new address
	hold    *hold
	idle    int // checks in a row that found nobody holding
	rest    time.Time
	other   *State // of the computer that holds it, if that is another one
	problem string
	view    View
	changed chan struct{}
}

type saved struct {
	Key  *Key `json:"key"`
	Term int  `json:"term"`
}

// hold is a running or starting session.
type hold struct {
	cancel context.CancelFunc
	done   chan struct{}
	up     bool
	link   string
}

// New returns a Manager. It does nothing until Run.
func New(c Config) *Manager {
	m := &Manager{Config: c, poke: make(chan struct{}, 1), changed: make(chan struct{})}
	if b, err := os.ReadFile(m.file()); err == nil {
		if err := json.Unmarshal(b, &m.saved); err != nil {
			log.Printf("%s: %v", m.file(), err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		log.Print(err)
	}
	m.view = m.look()
	return m
}

func (m *Manager) file() string { return filepath.Join(m.Dir, "address.json") }
func (m *Manager) work() string { return filepath.Join(m.Dir, "address") }

// Run keeps the address going until ctx ends. It serves h there.
func (m *Manager) Run(ctx context.Context, h http.Handler) {
	m.handler = h
	tick := time.NewTicker(checkEvery)
	defer tick.Stop()
	for {
		m.check(ctx)
		select {
		case <-ctx.Done():
			m.leave()
			return
		case <-tick.C:
		case <-m.poke:
		}
	}
}

// Host is the name of the address, or "" without one.
func (m *Manager) Host() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.saved.Key == nil {
		return ""
	}
	return m.saved.Key.Host
}

// View returns what to show, and a channel that closes when it changes.
func (m *Manager) View() (View, <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.view, m.changed
}

func (m *Manager) look() View {
	v := View{State: "off", Problem: m.problem}
	if m.saved.Key != nil {
		v.URL = "https://" + m.saved.Key.Host
		v.State = "starting"
	}
	up, link := false, ""
	switch {
	case m.hold != nil:
		up, link = m.hold.up, m.hold.link
	case m.other != nil:
		up, link = m.other.Up, m.other.Link
	case !m.wanted:
		return v
	}
	switch {
	case up:
		v.State = "on"
	case link != "":
		v.State, v.Link = "asking", link
	default:
		v.State = "starting"
	}
	return v
}

// show must be called with mu held, after a change.
func (m *Manager) show() {
	if v := m.look(); v != m.view {
		m.view = v
		close(m.changed)
		m.changed = make(chan struct{})
	}
}

// ServeState tells another computer how things are here.
func (m *Manager) ServeState(w http.ResponseWriter, _ *http.Request) {
	m.mu.Lock()
	s := State{Term: m.saved.Term, Holding: m.hold != nil && m.saved.Key != nil}
	if k := m.saved.Key; k != nil {
		s.ID, s.Rev = k.ID, k.Rev
	}
	if s.Holding {
		s.Up, s.Link = m.hold.up, m.hold.link
	}
	m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s)
}

// ServeKey hands the key to another computer of the owner. Pages never get it.
func (m *Manager) ServeKey(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	k := m.saved.Key
	m.mu.Unlock()
	if k == nil || r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(k)
}

// ServeStart asks for a new address, unless there is one.
func (m *Manager) ServeStart(w http.ResponseWriter, _ *http.Request) {
	m.mu.Lock()
	if m.saved.Key == nil {
		m.wanted, m.problem, m.rest = true, "", time.Time{}
		m.show()
	}
	m.mu.Unlock()
	select {
	case m.poke <- struct{}{}:
	default:
	}
	w.WriteHeader(http.StatusNoContent)
}

type peer struct {
	host string
	State
}

func (m *Manager) check(ctx context.Context) {
	net, err := m.Network()
	if err != nil {
		// The other computers can't see this one now, and take over.
		m.leave()
		return
	}
	peers := m.ask(ctx, net)
	if ctx.Err() != nil {
		return
	}

	m.mu.Lock()
	key, holding, term := m.saved.Key, m.hold != nil, m.saved.Term
	m.mu.Unlock()

	// Two computers may have been asked for an address while apart. The older one stays.
	var from *peer
	for i, p := range peers {
		if p.ID == "" {
			continue
		}
		id, rev := "", 0
		if from != nil {
			id, rev = from.ID, from.Rev
		} else if key != nil {
			id, rev = key.ID, key.Rev
		}
		if id == "" || p.ID < id || p.ID == id && p.Rev > rev {
			from = &peers[i]
		}
	}
	// A computer that slept may still think that it is the holder.
	lost := false
	for _, p := range peers {
		if p.Holding && key != nil && p.ID == key.ID && (p.Term > term || p.Term == term && p.host < net.Host) {
			lost = true
		}
	}
	if holding && (lost || from != nil && (key == nil || from.ID != key.ID)) {
		m.leave()
		holding = false
	}
	if from != nil && !holding {
		if k, err := m.fetch(ctx, from.host); err != nil {
			log.Printf("address: %s: %v", from.host, err)
		} else {
			m.mu.Lock()
			m.saved.Key, m.wanted, m.problem = k, false, ""
			m.save()
			m.mu.Unlock()
			key = k
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	defer m.show()
	before := 0
	m.other = nil
	for _, p := range peers {
		if p.Term > m.saved.Term {
			m.saved.Term = p.Term
		}
		if key != nil && p.ID == key.ID {
			if p.Holding {
				m.other = &p.State
			}
			if p.host < net.Host {
				before++
			}
		}
	}
	if m.hold != nil {
		if m.hold.up {
			m.keep()
		}
		return
	}
	switch {
	case m.other != nil:
		m.idle = 0
	case time.Now().Before(m.rest):
	case key != nil:
		// One unanswered question doesn't mean that the holder is gone, and
		// computers with an earlier name go first.
		if m.idle++; m.idle >= 2+2*before {
			m.take(ctx, net.Owner)
		}
	case m.wanted:
		m.take(ctx, net.Owner)
	}
}

// take must be called with mu held.
func (m *Manager) take(ctx context.Context, owner string) {
	fresh := m.saved.Key == nil
	m.idle = 0
	m.saved.Term++
	m.save()
	if err := m.unpack(); err != nil {
		m.fail(err, "failed")
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	h := &hold{cancel: cancel, done: make(chan struct{})}
	m.hold = h
	go func() {
		defer close(h.done)
		defer cancel()
		start := ctx
		if fresh {
			var stop context.CancelFunc
			start, stop = context.WithTimeout(ctx, approveFor)
			defer stop()
		}
		s, err := m.Open(start, m.work(), m.handler, func(link string) {
			m.mu.Lock()
			defer m.mu.Unlock()
			h.link = link
			m.show()
		})
		if err == nil && !strings.EqualFold(s.Owner, owner) {
			s.Close()
			err = errOtherAccount
		}
		m.mu.Lock()
		if err != nil {
			m.hold = nil
			if ctx.Err() == nil {
				problem := "failed"
				if errors.Is(err, errOtherAccount) {
					problem = "other-account"
				}
				m.fail(err, problem)
			}
			m.show()
			m.mu.Unlock()
			return
		}
		if m.saved.Key == nil {
			m.saved.Key = &Key{ID: newID()}
		}
		// The key is replaced, never changed, as others may be reading it.
		k := *m.saved.Key
		k.Host = s.Host
		m.saved.Key = &k
		h.up, h.link, m.wanted, m.problem = true, "", false, ""
		m.keep()
		m.show()
		m.mu.Unlock()
		log.Printf("address: serving https://%s", s.Host)
		select {
		case <-ctx.Done():
		case <-s.Lost: // starting again asks the owner
			log.Print("address: the approval has ended")
		}
		s.Close()
		m.mu.Lock()
		m.keep()
		m.hold = nil
		m.show()
		m.mu.Unlock()
	}()
}

var errOtherAccount = errors.New("approved with another Tailscale account")

// newID sorts by age.
func newID() string { return fmt.Sprintf("%013d-%s", time.Now().UnixMilli(), rand.Text()) }

func (m *Manager) fail(err error, problem string) {
	log.Printf("address: %v", err)
	m.problem, m.wanted, m.rest = problem, false, time.Now().Add(restAfter)
}

// leave gives the address up, and returns when it is free.
func (m *Manager) leave() {
	m.mu.Lock()
	h := m.hold
	m.mu.Unlock()
	if h != nil {
		h.cancel()
		<-h.done
	}
}

// ask asks the other computers that are on.
func (m *Manager) ask(ctx context.Context, net tailnet.Network) []peer {
	ctx, cancel := context.WithTimeout(ctx, askFor)
	defer cancel()
	own := m.Host()
	var mu sync.Mutex
	var wg sync.WaitGroup
	var out []peer
	for _, p := range net.Peers {
		if !p.Online || !p.Computer() || p.Host == own {
			continue
		}
		wg.Go(func() {
			var s State
			if m.get(ctx, p.Host, "/api/address", &s) == nil {
				mu.Lock()
				defer mu.Unlock()
				out = append(out, peer{p.Host, s})
			}
		})
	}
	wg.Wait()
	slices.SortFunc(out, func(a, b peer) int { return strings.Compare(a.host, b.host) })
	return out
}

func (m *Manager) fetch(ctx context.Context, host string) (*Key, error) {
	ctx, cancel := context.WithTimeout(ctx, askFor)
	defer cancel()
	k := new(Key)
	if err := m.get(ctx, host, "/api/address/key", k); err != nil {
		return nil, err
	}
	if k.ID == "" || k.Host == "" || len(k.Files) == 0 {
		return nil, errors.New("incomplete key")
	}
	return k, nil
}

func (m *Manager) get(ctx context.Context, host, path string, v any) error {
	r, err := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("https://%s:%d%s", host, m.Port, path), nil)
	if err != nil {
		return err
	}
	res, err := m.Client.Do(r)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New(res.Status)
	}
	return json.NewDecoder(io.LimitReader(res.Body, maxKeyBytes)).Decode(v)
}

// save must be called with mu held.
func (m *Manager) save() {
	b, err := json.Marshal(m.saved)
	if err == nil {
		err = os.MkdirAll(m.Dir, 0o700)
	}
	if err == nil {
		// A computer that is switched off meanwhile keeps the old file.
		if err = os.WriteFile(m.file()+".new", b, 0o600); err == nil {
			err = os.Rename(m.file()+".new", m.file())
		}
	}
	if err != nil {
		log.Printf("address: %v", err)
	}
}

// The files of a key: Tailscale's state, and certificates for the name.
func (m *Manager) unpack() error {
	if err := os.RemoveAll(m.work()); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(m.work(), "certs"), 0o700); err != nil {
		return err
	}
	if m.saved.Key == nil {
		return nil
	}
	for name, b := range m.saved.Key.Files {
		if !filepath.IsLocal(name) {
			return fmt.Errorf("bad file name %q", name)
		}
		if err := os.WriteFile(filepath.Join(m.work(), filepath.FromSlash(name)), b, 0o600); err != nil {
			return err
		}
	}
	return nil
}

// keep notes changes to the files, such as a new certificate, for the next
// holder. It must be called with mu held.
func (m *Manager) keep() {
	names := []string{"tailscaled.state"}
	certs, _ := os.ReadDir(filepath.Join(m.work(), "certs"))
	for _, c := range certs {
		if c.Type().IsRegular() {
			names = append(names, "certs/"+c.Name())
		}
	}
	files := map[string][]byte{}
	for _, n := range names {
		b, err := os.ReadFile(filepath.Join(m.work(), filepath.FromSlash(n)))
		if err != nil {
			return // being written; the next check gets it
		}
		files[n] = b
	}
	if m.saved.Key == nil || maps.EqualFunc(files, m.saved.Key.Files, bytes.Equal) {
		return
	}
	k := *m.saved.Key
	k.Files = files
	k.Rev++
	m.saved.Key = &k
	m.save()
}
