// Command fake stands in for Tailscale in the desktop test.
package main

import (
	"fmt"
	"net"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const status = `{
	"BackendState": "%s",
	"Self": {"DNSName": "md.test.ts.net.", "UserID": 1, "TailscaleIPs": ["100.1.1.1"]},
	"User": {"1": {"LoginName": "me@github"}},
	"CertDomains": ["md.test.ts.net"]
}`

func main() {
	// It also stands in for a program that opens files.
	if strings.HasPrefix(os.Args[1], "https://") {
		exe, _ := os.Executable()
		if err := os.WriteFile(filepath.Join(filepath.Dir(exe), "opened.txt"), []byte(os.Args[1]), 0o644); err != nil {
			panic(err)
		}
		return
	}
	exe, _ := os.Executable()
	file := func(name string) string { return filepath.Join(filepath.Dir(exe), name) }
	switch os.Args[1] {
	case "status":
		state := "Running"
		if b, err := os.ReadFile(file("state")); err == nil {
			state = string(b)
		}
		fmt.Printf(status+"\n", state)
	case "up": // waits until the test has signed in
		fmt.Fprint(os.Stderr, "\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/test\n\n")
		for {
			if _, err := os.Stat(file("signed-in")); err == nil {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		if err := os.WriteFile(file("state"), []byte("Running"), 0o644); err != nil {
			panic(err)
		}
	case "serve":
	case "front": // what "tailscale serve" does for real
		to := &url.URL{Scheme: "http", Host: "127.0.0.1:8787"}
		s := httptest.NewUnstartedServer(&httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(to)
			r.Out.Host = r.In.Host
			r.Out.Header.Set("Tailscale-User-Login", "me@github")
		}})
		l, err := net.Listen("tcp", "127.0.0.1:9443")
		if err != nil {
			panic(err)
		}
		s.Listener.Close()
		s.Listener = l
		s.StartTLS()
		select {}
	}
}
