package node

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"

	"github.com/Moulru/files-manager/internal/front"
	"github.com/Moulru/files-manager/internal/share"
	"github.com/Moulru/files-manager/internal/tailnet"
	"github.com/Moulru/files-manager/internal/transfer"
)

func TestOnlyOwnersDevicesGetIn(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := share.New([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	addressDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(addressDir, "address.json"), []byte(`{"key":{"id":"1","host":"files.tail1.ts.net","files":{"a":""}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	address := front.New(front.Config{Dir: addressDir})
	h := Handler(Config{Name: "md", Port: 8787, Share: s, Jobs: transfer.New(s, nil, filepath.Join(t.TempDir(), "jobs.json")), Web: fstest.MapFS{"index.html": {}}, Front: address,
		Network: func() (tailnet.Network, error) {
			return tailnet.Network{Owner: "me@github", Host: "md.tail1.ts.net", IPs: []string{"100.1.1.1"},
				Peers: []tailnet.Peer{{Host: "mac.tail1.ts.net"}}}, nil
		}})
	const host, login, from, origin = "md.tail1.ts.net:8787", "Tailscale-User-Login", "X-Forwarded-For", "Origin"
	for _, c := range []struct {
		name, host string
		header     map[string]string
		want       int
	}{
		{"owner", host, map[string]string{login: "Me@github", from: "100.2.2.2"}, 200},
		{"this computer", host, map[string]string{from: "100.1.1.1"}, 200},
		{"page of own device", host, map[string]string{login: "me@github", origin: "https://mac.tail1.ts.net:8787"}, 200},
		{"shared address", "files.tail1.ts.net", map[string]string{login: "me@github"}, 200},
		{"someone else at the shared address", "files.tail1.ts.net", map[string]string{login: "friend@github"}, 403},
		{"nobody at the shared address", "files.tail1.ts.net", nil, 403},
		{"page of the shared address", host, map[string]string{login: "me@github", origin: "https://files.tail1.ts.net"}, 200},
		{"someone else", host, map[string]string{login: "friend@github", from: "100.1.1.1"}, 403},
		{"tagged or unknown device", host, map[string]string{from: "100.3.3.3"}, 403},
		{"no identity", host, nil, 403},
		{"public internet", host, map[string]string{"Tailscale-Funnel-Request": "?1", from: "100.1.1.1"}, 403},
		{"other website", host, map[string]string{login: "me@github", origin: "https://evil.example"}, 403},
		{"other service on own device", host, map[string]string{login: "me@github", origin: "https://mac.tail1.ts.net"}, 403},
		{"rebound domain", "evil.example:8787", map[string]string{login: "me@github"}, 403},
	} {
		for _, path := range []string{"/", "/api/events", "/api/list?path=&folder=" + s.Folders()[0].ID, "/api/file?path=a.txt&folder=" + s.Folders()[0].ID, "/files/" + s.Folders()[0].ID + "/a.txt"} {
			r := httptest.NewRequest("GET", path, nil)
			r.Host = c.host
			for k, v := range c.header {
				r.Header.Set(k, v)
			}
			w := httptest.NewRecorder()
			// The event stream only ends when the page goes away.
			ctx, cancel := context.WithTimeout(r.Context(), 50*time.Millisecond)
			h.ServeHTTP(w, r.WithContext(ctx))
			cancel()
			if w.Code != c.want {
				t.Errorf("%s: GET %s = %d, want %d", c.name, path, w.Code, c.want)
			}
		}
	}
}
