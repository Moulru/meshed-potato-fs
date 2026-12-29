package tsfront

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"tailscale.com/derp/derpserver"
	"tailscale.com/feature/buildfeatures"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// Moves the address between two computers with a pretend Tailscale on this one.
func TestAddressMoves(t *testing.T) {
	if buildfeatures.HasUDPTransport {
		t.Skip("needs the tags in scripts/tags")
	}
	quiet := log.New(io.Discard, "", 0)
	relay := httptest.NewUnstartedServer(derpserver.Handler(derpserver.New(key.NewNode(), logger.Discard)))
	relay.Config.ErrorLog = quiet
	relay.StartTLS()
	defer relay.Close()
	control := &testcontrol.Server{Logf: logger.Discard, MagicDNSDomain: "lab.ts.net", DERPMap: &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {
		RegionID: 1, RegionCode: "lab", Nodes: []*tailcfg.DERPNode{{
			Name: "1", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none", STUNPort: -1,
			DERPPort: relay.Listener.Addr().(*net.TCPAddr).Port, InsecureForTests: true,
		}},
	}}}}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Config.ErrorLog = quiet
	control.HTTPTestServer.Start()
	defer control.HTTPTestServer.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()

	who := func(pc string) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode([]string{pc, r.Host, r.Header.Get("Tailscale-User-Login"), r.Header.Get("X-Forwarded-For")})
		})
	}
	visitor := &tsnet.Server{Dir: t.TempDir(), Hostname: "phone", ControlURL: control.HTTPTestServer.URL, UserLogf: logger.Discard}
	defer visitor.Close()
	if _, err := visitor.Up(ctx); err != nil {
		t.Fatal(err)
	}
	hc := &http.Client{Timeout: time.Second, Transport: &http.Transport{DisableKeepAlives: true, DialContext: visitor.Dial}}
	visit := func(want string) (login string) {
		for start := time.Now(); ; {
			r, _ := http.NewRequest("GET", "http://files.lab.ts.net/", nil)
			r.Header.Set("Tailscale-User-Login", "forged")
			r.Header.Set("X-Forwarded-For", "100.1.1.1")
			if res, err := hc.Do(r); err == nil {
				var got []string
				_ = json.NewDecoder(res.Body).Decode(&got)
				res.Body.Close()
				if len(got) == 4 && got[0] == want {
					if got[1] != "files.lab.ts.net" || got[2] == "forged" || got[3] != "" {
						t.Errorf("visitor = %q", got)
					}
					t.Logf("%s answered after %v", want, time.Since(start).Round(time.Millisecond))
					return got[2]
				}
			}
			if time.Since(start) > 10*time.Second {
				t.Fatalf("%s doesn't answer", want)
			}
			time.Sleep(50 * time.Millisecond)
		}
	}

	a, b := t.TempDir(), t.TempDir()
	first, err := open(ctx, a, control.HTTPTestServer.URL, who("a"), func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	visit("a")
	first.Close()
	state, err := os.ReadFile(filepath.Join(a, "tailscaled.state"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(b, "tailscaled.state"), state, 0o600); err != nil {
		t.Fatal(err)
	}
	second, err := open(ctx, b, control.HTTPTestServer.URL, who("b"), func(string) { t.Error("asked to approve again") })
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	if second.Host != first.Host || second.Host != "files.lab.ts.net" {
		t.Errorf("hosts = %q, %q", first.Host, second.Host)
	}
	if login := visit("b"); login == "" {
		t.Error("the visitor has no name")
	}
	select {
	case <-second.Lost:
		t.Error("lost too early")
	default:
	}
	control.SetExpireAllNodes(true)
	select {
	case <-second.Lost:
	case <-time.After(15 * time.Second):
		t.Error("an expired approval wasn't noticed")
	}
}
