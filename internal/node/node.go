// Package node serves this computer's shared folders, and the page that shows
// them, to its owner's devices. Every computer runs the same node; the browser
// talks to each one directly, so there is no central server.
package node

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/Moulru/files-manager/internal/front"
	"github.com/Moulru/files-manager/internal/share"
	"github.com/Moulru/files-manager/internal/tailnet"
	"github.com/Moulru/files-manager/internal/transfer"
)

// Config configures a node.
type Config struct {
	Name    string
	Port    int
	Share   *share.Share
	Jobs    *transfer.Manager
	Front   *front.Manager
	Web     fs.FS
	Network func() (tailnet.Network, error)
}

type node struct{ Config }

// Handler returns the node's HTTP handler. It must only be reachable through
// Tailscale Serve and the shared address, which set the headers that identify
// the visitor.
func Handler(c Config) http.Handler {
	n := node{c}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/events", n.events)
	mux.HandleFunc("GET /api/list", c.Share.List)
	mux.HandleFunc("GET /api/tree", c.Share.ServeTree)
	mux.HandleFunc("GET /api/file", c.Share.File)
	mux.HandleFunc("GET /files/{folder}/{path...}", c.Share.Address)
	mux.HandleFunc("DELETE /api/file", c.Share.Delete)
	mux.HandleFunc("POST /api/folder", c.Share.NewFolder)
	mux.HandleFunc("POST /api/move", c.Share.Move)
	mux.HandleFunc("POST /api/upload", c.Share.Upload)
	mux.HandleFunc("PUT /api/upload", c.Share.Upload)
	mux.HandleFunc("DELETE /api/upload", c.Share.Upload)
	mux.HandleFunc("POST /api/jobs", n.copy)
	mux.HandleFunc("POST /api/jobs/{id}/retry", n.retry)
	mux.HandleFunc("DELETE /api/jobs/{id}", n.cancel)
	mux.HandleFunc("GET /api/address", c.Front.ServeState)
	mux.HandleFunc("GET /api/address/key", c.Front.ServeKey)
	mux.HandleFunc("POST /api/address", c.Front.ServeStart)
	mux.Handle("GET /", http.FileServerFS(c.Web))
	return n.guard(mux)
}

// guard admits only the owner's own devices, and only pages served by them.
func (n node) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		net, err := n.Network()
		if err != nil {
			log.Print(err)
			http.Error(w, "이 PC의 Tailscale이 연결돼 있지 않아요.", http.StatusServiceUnavailable)
			return
		}
		// A page that points its own domain at this machine has another host name.
		if !strings.EqualFold(r.Host, n.address(net.Host)) && !n.isFront(r.Host) || !isOwner(r, net) {
			http.Error(w, "이 PC 주인의 Tailscale 계정으로 연결된 기기에서만 열 수 있어요.", http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Vary", "Origin")
		if origin := r.Header.Get("Origin"); origin != "" {
			if !n.trusted(origin, net) {
				http.Error(w, "unknown page", http.StatusForbidden)
				return
			}
			h.Set("Access-Control-Allow-Origin", origin)
			// Browsers ask before a page of another computer changes something here.
			if r.Method == http.MethodOptions {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE")
				h.Set("Access-Control-Allow-Headers", "Content-Type")
				h.Set("Access-Control-Max-Age", "7200")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		_, suffix, _ := strings.Cut(net.Host, ".")
		h.Set("Content-Security-Policy", fmt.Sprintf(
			"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://*.%s; frame-ancestors 'none'; base-uri 'none'",
			n.address(suffix)))
		h.Set("X-Content-Type-Options", "nosniff")
		// Chromium blocks dragging a file out of a page with "no-referrer".
		// Other sites still see only the origin.
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/files/") {
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

// isOwner trusts headers that Tailscale Serve sets and strips from visitors.
func isOwner(r *http.Request, net tailnet.Network) bool {
	if r.Header.Get("Tailscale-Funnel-Request") != "" {
		return false // came from the public internet
	}
	if login := r.Header.Get("Tailscale-User-Login"); login != "" {
		return strings.EqualFold(login, net.Owner)
	}
	// Serve may not name the user when a computer opens its own page.
	return slices.Contains(net.IPs, r.Header.Get("X-Forwarded-For"))
}

func (n node) address(host string) string { return fmt.Sprintf("%s:%d", host, n.Port) }

// isFront tells whether host is the address that the computers share.
func (n node) isFront(host string) bool {
	own := n.Front.Host()
	return own != "" && strings.EqualFold(host, own)
}

func (n node) trusted(origin string, net tailnet.Network) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" {
		return false
	}
	return strings.EqualFold(u.Host, n.address(net.Host)) || n.isFront(u.Host) ||
		slices.ContainsFunc(net.Peers, func(p tailnet.Peer) bool { return strings.EqualFold(u.Host, n.address(p.Host)) })
}

// copy starts copying files from one of the owner's computers to this one.
func (n node) copy(w http.ResponseWriter, r *http.Request) {
	var req transfer.Request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	net, err := n.Network()
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	if u, err := url.Parse(req.From); err != nil || n.isFront(u.Host) || !n.trusted(req.From, net) {
		http.Error(w, "unknown computer", http.StatusForbidden)
		return
	}
	u, _ := url.Parse(req.From)
	req.From = "https://" + strings.ToLower(u.Host)
	if req.From == "https://"+n.address(net.Host) {
		req.From = ""
	}
	n.answer(w, n.Jobs.Start(req))
}

func (n node) retry(w http.ResponseWriter, r *http.Request) {
	n.answer(w, n.Jobs.Retry(r.PathValue("id")))
}

func (n node) cancel(w http.ResponseWriter, r *http.Request) {
	n.Jobs.Remove(r.PathValue("id"))
	w.WriteHeader(http.StatusNoContent)
}

func (n node) answer(w http.ResponseWriter, err error) {
	if err != nil {
		http.Error(w, err.Error(), share.Status(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type member struct {
	Host   string `json:"host"`
	URL    string `json:"url"`
	OS     string `json:"os"`
	Online bool   `json:"online"`
}

// members lists the owner's devices, this one first. Whether a device runs a
// node is for the browser to find out.
func (n node) members(net tailnet.Network) []member {
	out := []member{{net.Host, "https://" + n.address(net.Host), runtime.GOOS, true}}
	for _, p := range net.Peers {
		if n.isFront(p.Host) {
			continue // not a computer
		}
		out = append(out, member{p.Host, "https://" + n.address(p.Host), p.OS, p.Online})
	}
	return out
}

const (
	checkEvery = 5 * time.Second
	beatEvery  = 15 * time.Second
)

// events is one connection that stays open while a page is shown. It says what
// this computer shares, then who else is there whenever that changes. The beat
// lets the page notice a computer that fell asleep, and keeps the path through
// Tailscale warm so that the next request is quick.
func (n node) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	out := http.NewResponseController(w)
	send := func(event string, v any) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b); err != nil {
			return err
		}
		return out.Flush()
	}
	net, _ := n.Network() // the visitor got in, so this is known
	if send("node", map[string]any{"name": n.Name, "os": runtime.GOOS, "folders": n.Share.Folders(), "owner": net.Owner}) != nil {
		return
	}
	jobs, changed := n.Jobs.Jobs()
	if send("jobs", jobs) != nil {
		return
	}
	address, moved := n.Front.View()
	if send("address", address) != nil {
		return
	}
	var last []member
	check, beat := time.NewTicker(checkEvery), time.NewTicker(beatEvery)
	defer check.Stop()
	defer beat.Stop()
	for {
		if net, err := n.Network(); err == nil {
			if now := n.members(net); !slices.Equal(now, last) {
				if send("network", now) != nil {
					return
				}
				last = now
			}
		}
		select {
		case <-r.Context().Done():
			return
		case <-changed:
			jobs, changed = n.Jobs.Jobs()
			if send("jobs", jobs) != nil {
				return
			}
			continue
		case <-moved:
			address, moved = n.Front.View()
			if send("address", address) != nil {
				return
			}
		case <-check.C:
		case <-beat.C:
			if send("beat", nil) != nil {
				return
			}
		}
	}
}
