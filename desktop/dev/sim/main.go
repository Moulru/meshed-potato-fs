// Command sim stands in for the sharing program during development. It runs two
// computers in one process, and plays the part of Tailscale between them.
// Everything it keeps is in the folder that SIM names:
//
//	PC 1, PC 2   what the computers share
//	off          while this file exists, PC 2 can't be reached
//	address      while this file exists, PC 1 sees another shared address, files-1
//	slow         while this file exists, files arrive at about 5 MB/s
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Moulru/files-manager/internal/front"
	"github.com/Moulru/files-manager/internal/node"
	"github.com/Moulru/files-manager/internal/share"
	"github.com/Moulru/files-manager/internal/tailnet"
	"github.com/Moulru/files-manager/internal/transfer"
)

const (
	port   = 8788 // the real program, which uses 8787, may run at the same time
	owner  = "me@github"
	suffix = ".sim.localhost" // browsers look for this on the computer itself
)

var dir = os.Getenv("SIM")

func main() {
	if dir == "" || len(os.Args) < 2 {
		log.Fatal("start this with: npm run dev")
	}
	switch os.Args[1] {
	case "status":
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"name": "PC 1", "folders": []string{filepath.Join(dir, "PC 1")}, "owner": owner,
			"url": fmt.Sprintf("https://pc1%s:%d", suffix, port),
		})
	case "run":
		if err := run(); err != nil {
			log.Fatal(err)
		}
	default:
		log.Fatal("개발 환경에서는 설정을 바꿀 수 없어요.")
	}
}

func run() error {
	link := &link{}
	link.check()
	go func() {
		for range time.Tick(200 * time.Millisecond) {
			link.check()
		}
	}()
	pc1, err := computer("pc1", "PC 1", "pc2", link)
	if err != nil {
		return err
	}
	pc2, err := computer("pc2", "PC 2", "pc1", link)
	if err != nil {
		return err
	}
	pc2 = link.limit(pc2)

	// The program of the previous run may still be closing.
	var l net.Listener
	for range 20 {
		if l, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port)); err == nil {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if err != nil {
		return err
	}
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Tailscale-User-Login", owner)
		if strings.HasPrefix(r.Host, "files-1.") {
			http.Error(w, "nothing runs here", http.StatusBadGateway)
		} else if r.Host == fmt.Sprintf("pc2%s:%d", suffix, port) {
			pc2.ServeHTTP(w, r)
		} else {
			pc1.ServeHTTP(w, r)
		}
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0) // cut connections are intended
	s.EnableHTTP2 = true
	s.Listener.Close()
	s.Listener = l
	s.StartTLS()
	if err := errors.Join(forPrograms(port+1, "pc1", pc1), forPrograms(port+2, "pc2", pc2)); err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, os.Stdin) // ends with the app
	return nil
}

// forPrograms serves the files of a computer to players and the like. They
// neither find the pretend names nor accept the certificate.
func forPrograms(at int, host string, pc http.Handler) error {
	l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", at))
	if err != nil {
		return err
	}
	go http.Serve(l, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/files/") {
			http.NotFound(w, r)
			return
		}
		r.Host = fmt.Sprintf("%s%s:%d", host, suffix, port)
		r.Header.Set("Tailscale-User-Login", owner)
		pc.ServeHTTP(w, r)
	}))
	return nil
}

func computer(host, name, other string, link *link) (http.Handler, error) {
	folder := filepath.Join(dir, name)
	if _, err := os.Stat(folder); err != nil {
		if err := fill(folder, name); err != nil {
			return nil, err
		}
	}
	s, err := share.New([]string{folder})
	if err != nil {
		return nil, err
	}
	client := transfer.NewClient()
	t := client.Transport.(*http.Transport)
	t.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} // only ever reaches this process
	t.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "tcp", fmt.Sprintf("127.0.0.1:%d", port))
	}
	network := func() (tailnet.Network, error) {
		online := other == "pc1" || link.context().Err() == nil
		peers := []tailnet.Peer{{Host: other + suffix, OS: "windows", Online: online}}
		if _, err := os.Stat(filepath.Join(dir, "address")); err == nil && host == "pc1" {
			peers = append(peers, tailnet.Peer{Host: "files-1" + suffix, OS: "windows", Online: true})
		}
		return tailnet.Network{Owner: owner, Host: host + suffix, Peers: peers}, nil
	}
	address := front.New(front.Config{Dir: filepath.Join(dir, host), Port: port, Network: network, Client: client, Open: openAddress})
	h := node.Handler(node.Config{
		Name: name, Port: port, Share: s, Front: address, Network: network,
		Jobs: transfer.New(s, client, filepath.Join(dir, host+"-jobs.json")),
		Web:  os.DirFS(os.Getenv("SIM_WEB")),
	})
	go address.Run(context.Background(), h)
	return h, nil
}

// openAddress pretends that the owner approves the shared address after a few
// seconds. The address itself doesn't open here.
func openAddress(ctx context.Context, dir string, _ http.Handler, ask func(string)) (*front.Session, error) {
	file := filepath.Join(dir, "tailscaled.state")
	if _, err := os.Stat(file); err != nil {
		ask("https://login.tailscale.com/a/example")
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(3 * time.Second):
		}
		if err := os.WriteFile(file, []byte("{}"), 0o600); err != nil {
			return nil, err
		}
	}
	return &front.Session{Host: "files" + suffix, Owner: owner, Close: func() {}}, nil
}

// fill gives a new computer something to try things with.
func fill(folder, name string) error {
	for _, d := range []string{"문서/회의록", "사진", "빈 폴더"} {
		if err := os.MkdirAll(filepath.Join(folder, d), 0o755); err != nil {
			return err
		}
	}
	for _, f := range []string{"메모.txt", "문서/보고서.txt", "문서/회의록/1월.txt", name + "에만 있는 파일.txt"} {
		if err := os.WriteFile(filepath.Join(folder, f), []byte(name+" "+f+"\n"), 0o644); err != nil {
			return err
		}
	}
	big, err := os.Create(filepath.Join(folder, name+" 큰 파일.bin"))
	if err != nil {
		return err
	}
	return errors.Join(big.Truncate(200<<20), big.Close())
}

// link is the way to PC 2.
type link struct {
	mu     sync.Mutex
	up     context.Context // ends when PC 2 goes away
	cut    context.CancelFunc
	slowly bool
}

func exists(name string) bool {
	_, err := os.Stat(filepath.Join(dir, name))
	return err == nil
}

func (l *link) check() {
	off, slow := exists("off"), exists("slow")
	l.mu.Lock()
	defer l.mu.Unlock()
	l.slowly = slow
	if l.up == nil || !off && l.up.Err() != nil {
		l.up, l.cut = context.WithCancel(context.Background())
	}
	if off {
		l.cut()
	}
}

func (l *link) context() context.Context {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.up
}

func (l *link) wait(n int) {
	l.mu.Lock()
	slow := l.slowly
	l.mu.Unlock()
	if slow {
		time.Sleep(time.Duration(n) * time.Second / (5 << 20))
	}
}

func (l *link) limit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := l.context()
		if up.Err() != nil {
			panic(http.ErrAbortHandler)
		}
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		defer context.AfterFunc(up, cancel)()
		r = r.WithContext(ctx)
		r.Body = body{r.Body, up, l}
		next.ServeHTTP(writer{w, up, l}, r)
		if up.Err() != nil {
			panic(http.ErrAbortHandler)
		}
	})
}

type writer struct {
	http.ResponseWriter
	up   context.Context
	link *link
}

func (w writer) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w writer) Write(b []byte) (int, error) {
	if w.up.Err() != nil {
		panic(http.ErrAbortHandler)
	}
	w.link.wait(len(b))
	return w.ResponseWriter.Write(b)
}

type body struct {
	io.ReadCloser
	up   context.Context
	link *link
}

func (b body) Read(p []byte) (int, error) {
	if b.up.Err() != nil {
		return 0, io.ErrUnexpectedEOF
	}
	n, err := b.ReadCloser.Read(p)
	b.link.wait(n)
	return n, err
}
