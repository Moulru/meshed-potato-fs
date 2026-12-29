package front

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Moulru/files-manager/internal/tailnet"
)

// lab is a few computers with pretend time and no network.
type lab struct {
	t    *testing.T
	pcs  map[string]*pc
	most int // computers that held the address at once
}

type pc struct {
	*Manager
	lab     *lab
	on      bool // others reach it
	serving bool
	owner   string
	fail    bool
	lost    chan struct{}
	stop    context.CancelFunc
	done    chan struct{}
}

func (l *lab) RoundTrip(r *http.Request) (*http.Response, error) {
	p := l.pcs[strings.TrimSuffix(r.URL.Host, ":1")]
	if p == nil || !p.on {
		<-r.Context().Done() // a computer that is off never answers
		return nil, r.Context().Err()
	}
	w := httptest.NewRecorder()
	if strings.HasSuffix(r.URL.Path, "/key") {
		p.ServeKey(w, r)
	} else {
		p.ServeState(w, r)
	}
	return w.Result(), nil
}

func (l *lab) add(host string) *pc {
	p := &pc{lab: l, owner: "me"}
	l.pcs[host] = p
	p.Manager = New(Config{
		Dir: l.t.TempDir(), Port: 1, Client: &http.Client{Transport: l},
		Network: func() (tailnet.Network, error) {
			if !p.on {
				return tailnet.Network{}, errors.New("off")
			}
			n := tailnet.Network{Owner: "me", Host: host}
			for h := range l.pcs {
				if h != host {
					n.Peers = append(n.Peers, tailnet.Peer{Host: h, OS: "windows", Online: true})
				}
			}
			return n, nil
		},
		Open: func(ctx context.Context, dir string, _ http.Handler, link func(string)) (*Session, error) {
			state := filepath.Join(dir, "tailscaled.state")
			if _, err := os.Stat(state); err != nil {
				link("https://login/" + host)
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(20 * time.Second):
				}
				os.WriteFile(state, []byte(host), 0o600)
			}
			time.Sleep(3 * time.Second)
			if p.fail {
				return nil, errors.New("broken")
			}
			p.serving = true
			l.count()
			p.lost = make(chan struct{})
			return &Session{Host: "files", Owner: p.owner, Lost: p.lost, Close: func() { p.serving = false }}, nil
		},
	})
	p.start()
	return p
}

func (p *pc) start() {
	ctx, cancel := context.WithCancel(context.Background())
	p.on, p.stop, p.done = true, cancel, make(chan struct{})
	go func() {
		defer close(p.done)
		p.Run(ctx, nil)
	}()
}

func (l *lab) count() {
	n := 0
	for _, p := range l.pcs {
		if p.serving && p.on {
			n++
		}
	}
	l.most = max(l.most, n)
}

// only waits and then expects that just p serves the address.
func (l *lab) only(p *pc, after time.Duration) {
	l.t.Helper()
	time.Sleep(after)
	synctest.Wait()
	for host, o := range l.pcs {
		if o.on && o.serving != (o == p) {
			l.t.Errorf("%s: serving = %v", host, o.serving)
		}
		if v, _ := o.View(); o.on && (v.State != "on" || v.URL != "https://files") {
			l.t.Errorf("%s shows %+v", host, v)
		}
	}
}

func run(t *testing.T, f func(*lab)) {
	synctest.Test(t, func(t *testing.T) {
		l := &lab{t: t, pcs: map[string]*pc{}}
		f(l)
		for _, p := range l.pcs {
			p.stop()
			<-p.done
		}
	})
}

func (p *pc) ask() { p.ServeStart(httptest.NewRecorder(), nil) }

func TestOneComputerAtATime(t *testing.T) {
	run(t, func(l *lab) {
		a, b, c := l.add("a"), l.add("b"), l.add("c")
		time.Sleep(time.Minute)
		if v, _ := b.View(); v != (View{State: "off"}) {
			t.Errorf("before: %+v", v)
		}
		b.ask()
		time.Sleep(10 * time.Second)
		if v, _ := b.View(); v.State != "asking" || v.Link != "https://login/b" {
			t.Errorf("asking: %+v", v)
		}
		l.only(b, 30*time.Second) // a has the earlier name, but nothing moves without need

		b.on = false // power cut; b itself doesn't get to do anything
		b.stop()
		l.only(a, 25*time.Second)

		b.start()
		l.only(a, 20*time.Second)

		a.stop() // quit
		<-a.done
		a.on = false
		l.only(b, 25*time.Second)
		if l.most != 1 {
			t.Errorf("%d computers held the address at once", l.most)
		}
		_ = c
	})
}

func TestWakesUpWhileAnotherHoldsIt(t *testing.T) {
	run(t, func(l *lab) {
		a, b := l.add("a"), l.add("b")
		a.ask()
		l.only(a, 40*time.Second)
		// a sleeps: nobody reaches it, but it still thinks that it serves.
		net := a.Network
		frozen := make(chan struct{})
		a.Network = func() (tailnet.Network, error) { <-frozen; return net() }
		time.Sleep(checkEvery)
		a.on = false
		l.only(b, 25*time.Second)
		a.on = true
		close(frozen)
		l.only(b, 10*time.Second)
	})
}

func TestTwoAddressesBecomeOne(t *testing.T) {
	run(t, func(l *lab) {
		a := l.add("a")
		a.ask()
		l.only(a, 40*time.Second)
		a.on = false
		time.Sleep(10 * time.Second)
		b := l.add("b")
		b.ask()
		l.only(b, 40*time.Second)
		a.on = true
		time.Sleep(40 * time.Second)
		if a.saved.Key.ID != b.saved.Key.ID || string(b.saved.Key.Files["tailscaled.state"]) != "a" {
			t.Error("the older address didn't stay")
		}
		if a.serving == b.serving {
			t.Errorf("serving: %v, %v", a.serving, b.serving)
		}
	})
}

func TestAnotherComputerHelpsOut(t *testing.T) {
	run(t, func(l *lab) {
		a, b, c := l.add("a"), l.add("b"), l.add("c")
		c.ask()
		l.only(c, 40*time.Second)
		a.fail = true
		c.stop()
		<-c.done
		c.on = false
		l.only(b, 50*time.Second)
	})
}

func TestApprovalEnds(t *testing.T) {
	run(t, func(l *lab) {
		a := l.add("a")
		a.ask()
		l.only(a, 40*time.Second)
		close(a.lost)
		synctest.Wait()
		if v, _ := a.View(); v.State == "on" || a.serving {
			t.Errorf("%+v, serving = %v", v, a.serving)
		}
		l.only(a, 20*time.Second)
	})
}

func TestApprovedWithAnotherAccount(t *testing.T) {
	run(t, func(l *lab) {
		a := l.add("a")
		a.owner = "friend"
		a.ask()
		time.Sleep(time.Minute)
		if v, _ := a.View(); v != (View{State: "off", Problem: "other-account"}) || a.serving {
			t.Errorf("%+v, serving = %v", v, a.serving)
		}
	})
}

func TestPagesNeverGetTheKey(t *testing.T) {
	m := New(Config{Dir: t.TempDir()})
	m.saved.Key = &Key{ID: "1", Host: "files", Files: map[string][]byte{"tailscaled.state": []byte("secret")}}
	for header, want := range map[string]int{"X-Other": 200, "Origin": 404, "Sec-Fetch-Site": 404} {
		r := httptest.NewRequest("GET", "/api/address/key", nil)
		r.Header.Set(header, "same-origin")
		w := httptest.NewRecorder()
		m.ServeKey(w, r)
		if w.Code != want {
			t.Errorf("%s: %d", header, w.Code)
		}
	}
}
