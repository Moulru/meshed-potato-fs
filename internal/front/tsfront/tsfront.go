// Package tsfront runs the shared address as a small Tailscale device inside
// this program, without a network adapter or administrator rights.
//
// Build with the tags in scripts/tags. They leave out everything that listens
// on the network, as Windows would ask the owner about its firewall. Traffic
// takes Tailscale's relays, which is plenty for the page: files go straight
// from computer to computer.
package tsfront

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/feature/buildfeatures"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"

	"github.com/Moulru/files-manager/internal/front"
)

// name is what the device is called in the owner's account.
const name = "files"

const checkEvery = 5 * time.Second

var loginLink = regexp.MustCompile(`https://\S+`)

// Open implements front.Open.
func Open(ctx context.Context, dir string, h http.Handler, link func(string)) (*front.Session, error) {
	return open(ctx, dir, "", h, link)
}

func open(ctx context.Context, dir, control string, h http.Handler, link func(string)) (*front.Session, error) {
	if buildfeatures.HasUDPTransport || buildfeatures.HasPeerAPIServer || buildfeatures.HasPortMapper || buildfeatures.HasLogTail {
		return nil, errors.New("built without the tags in scripts/tags")
	}
	envknob.SetNoLogsNoSupport()
	s := &tsnet.Server{
		Dir: dir, Hostname: name, ControlURL: control,
		UserLogf: func(format string, args ...any) {
			if l := loginLink.FindString(fmt.Sprintf(format, args...)); l != "" && strings.Contains(format, "go to") {
				link(l)
			}
		},
	}
	ok := false
	defer func() {
		if !ok {
			s.Close()
		}
	}()
	st, err := s.Up(ctx)
	if err != nil {
		return nil, err
	}
	if st.Self == nil || len(st.Self.TailscaleIPs) == 0 {
		return nil, errors.New("no address")
	}
	lc, err := s.LocalClient()
	if err != nil {
		return nil, err
	}
	host := strings.ToLower(strings.TrimSuffix(st.Self.DNSName, "."))
	quiet := log.New(io.Discard, "", 0)

	plain, err := s.Listen("tcp", ":80")
	if err != nil {
		return nil, err
	}
	// Typing just the name should work.
	next := http.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://"+host+"/", http.StatusFound)
	}))
	if control == "" {
		secure, err := s.ListenTLS("tcp", ":443")
		if err != nil {
			return nil, err
		}
		srv := &http.Server{Handler: identify(lc, h), ReadHeaderTimeout: 10 * time.Second, ErrorLog: quiet}
		go srv.Serve(secure)
		// The first certificate takes a while, so don't wait for a visitor.
		go func() {
			if _, _, err := lc.CertPair(context.Background(), host); err != nil {
				log.Printf("address: certificate: %v", err)
			}
		}()
	} else {
		next = identify(lc, h) // a pretend Tailscale has no certificates
	}
	go (&http.Server{Handler: next, ReadHeaderTimeout: 10 * time.Second, ErrorLog: quiet}).Serve(plain)
	greet(lc)
	ok = true
	lost := make(chan struct{})
	go func() {
		defer close(lost)
		watch(lc)
	}()
	return &front.Session{Host: host, Owner: st.User[st.Self.UserID].LoginName, Lost: lost, Close: func() { s.Close() }}, nil
}

// watch returns when the approval has expired, the device was removed from the
// account, or the address is closed.
func watch(lc *local.Client) {
	for {
		time.Sleep(checkEvery)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		st, err := lc.StatusWithoutPeers(ctx)
		cancel()
		if err != nil || st.BackendState == "NeedsLogin" {
			return
		}
	}
}

// identify says who the visitor is, like Tailscale Serve does.
func identify(lc *local.Client, h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k := range r.Header {
			if strings.HasPrefix(k, "Tailscale-") || k == "X-Forwarded-For" {
				r.Header.Del(k)
			}
		}
		who, err := lc.WhoIs(r.Context(), r.RemoteAddr)
		if err == nil && who.UserProfile != nil && !who.Node.IsTagged() {
			r.Header.Set("Tailscale-User-Login", who.UserProfile.LoginName)
		}
		h.ServeHTTP(w, r)
	})
}

// greet makes the owner's devices notice that another computer answers now.
// They would keep using the keys of the last one for up to 15 seconds.
func greet(lc *local.Client) {
	go func() {
		for range 3 {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			st, err := lc.Status(ctx)
			if err != nil {
				cancel()
				return
			}
			for _, p := range st.Peer {
				if p.Online && p.UserID == st.Self.UserID && len(p.TailscaleIPs) > 0 {
					go lc.Ping(ctx, p.TailscaleIPs[0], tailcfg.PingTSMP)
				}
			}
			time.Sleep(time.Second)
			context.AfterFunc(ctx, cancel)
		}
	}()
}
