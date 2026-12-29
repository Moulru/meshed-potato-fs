// Package tailnet asks the installed Tailscale app who and where this
// computer's own devices are.
package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"
)

// Errors that the owner can fix.
var (
	ErrNotInstalled = errors.New("Tailscale is not installed")
	ErrNotRunning   = errors.New("Tailscale is not running")
	ErrStarting     = errors.New("Tailscale is still connecting")
	ErrStopped      = errors.New("Tailscale is not connected")
	ErrSignedOut    = errors.New("Tailscale is not signed in")
	ErrUnapproved   = errors.New("an admin of the Tailscale network must approve this computer")
	ErrTagged       = errors.New("this computer must be signed in to Tailscale as a person")
	ErrNoDNS        = errors.New("MagicDNS is off in Tailscale")
)

// Peer is another device that belongs to the same person.
type Peer struct {
	Host   string // full Tailscale name, such as md.example.ts.net
	OS     string
	Online bool
}

// Computer tells computers from phones and tablets.
func (p Peer) Computer() bool {
	return slices.Contains([]string{"windows", "macos", "darwin", "linux"}, strings.ToLower(p.OS))
}

// Network describes this computer and the owner's other devices.
type Network struct {
	Owner string // Tailscale login
	Host  string
	HTTPS bool // the account allows certificates
	IPs   []string
	Peers []Peer
}

// command runs the Tailscale command line tool.
func command(ctx context.Context, args ...string) *exec.Cmd {
	name := "tailscale"
	if _, err := exec.LookPath(name); err != nil {
		for _, p := range []string{
			`C:\Program Files\Tailscale\tailscale.exe`,
			"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
			"/opt/homebrew/bin/tailscale",
			"/usr/local/bin/tailscale",
		} {
			if _, err := os.Stat(p); err == nil {
				name = p
				break
			}
		}
	}
	c := exec.CommandContext(ctx, name, args...)
	// The Mac app opens its window instead of acting as a command without this.
	c.Env = append(os.Environ(), "TAILSCALE_BE_CLI=1")
	return c
}

// Serve makes the local port reachable from the tailnet over HTTPS, and keeps
// it so after a restart.
func Serve(ctx context.Context, port int) error {
	c := command(ctx, "serve", "--bg", fmt.Sprintf("--https=%d", port), fmt.Sprintf("http://127.0.0.1:%d", port))
	hideWindow(c)
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	return c.Run()
}

const (
	freshFor  = 5 * time.Second
	usableFor = time.Minute
)

// Client remembers the network, so that requests don't wait for Tailscale.
type Client struct {
	mu      sync.Mutex
	at      time.Time
	net     Network
	err     error
	reading bool
}

// Network returns this computer's view of the tailnet. An answer that is a few
// seconds old is returned at once and refreshed in the background.
func (c *Client) Network() (Network, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	age := time.Since(c.at)
	switch {
	case age < freshFor:
	case age < usableFor && c.err == nil:
		if !c.reading {
			c.reading = true
			go func() {
				net, err := read()
				c.mu.Lock()
				defer c.mu.Unlock()
				c.net, c.err, c.at, c.reading = net, err, time.Now(), false
			}()
		}
	default:
		c.net, c.err = read()
		c.at = time.Now()
	}
	return c.net, c.err
}

func read() (Network, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := command(ctx, "status", "--json")
	hideWindow(cmd)
	out, err := cmd.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return Network{}, ErrNotInstalled
	}
	if err != nil {
		return Network{}, fmt.Errorf("%w: %v", ErrNotRunning, err)
	}
	return parse(out)
}

func parse(status []byte) (Network, error) {
	type node struct {
		DNSName      string
		OS           string
		UserID       int64
		Online       bool
		Tags         []string
		TailscaleIPs []string
	}
	var s struct {
		BackendState string
		Self         *node
		Peer         map[string]node
		User         map[int64]struct{ LoginName string }
		CertDomains  []string
	}
	if err := json.Unmarshal(status, &s); err != nil {
		return Network{}, err
	}
	switch s.BackendState {
	case "Running":
	case "Stopped":
		return Network{}, ErrStopped
	case "NeedsLogin":
		return Network{}, ErrSignedOut
	case "NeedsMachineAuth":
		return Network{}, ErrUnapproved
	default:
		return Network{}, ErrStarting
	}
	if s.Self == nil {
		return Network{}, ErrStarting
	}
	n := Network{
		Owner: s.User[s.Self.UserID].LoginName,
		Host:  strings.ToLower(strings.TrimSuffix(s.Self.DNSName, ".")),
		HTTPS: len(s.CertDomains) > 0,
		IPs:   s.Self.TailscaleIPs,
	}
	if n.Owner == "" || len(s.Self.Tags) > 0 {
		return Network{}, ErrTagged
	}
	if n.Host == "" {
		return Network{}, ErrNoDNS
	}
	for _, p := range s.Peer {
		if p.UserID != s.Self.UserID || len(p.Tags) > 0 || p.DNSName == "" {
			continue // someone else's device
		}
		n.Peers = append(n.Peers, Peer{Host: strings.ToLower(strings.TrimSuffix(p.DNSName, ".")), OS: p.OS, Online: p.Online})
	}
	slices.SortFunc(n.Peers, func(a, b Peer) int { return strings.Compare(a.Host, b.Host) })
	return n, nil
}
