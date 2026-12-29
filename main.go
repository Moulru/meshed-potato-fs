// Meshed Potato FS shows the files of all your computers in one browser page.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"

	"github.com/Moulru/files-manager/internal/front"
	"github.com/Moulru/files-manager/internal/front/tsfront"
	"github.com/Moulru/files-manager/internal/node"
	"github.com/Moulru/files-manager/internal/share"
	"github.com/Moulru/files-manager/internal/tailnet"
	"github.com/Moulru/files-manager/internal/transfer"
	"github.com/Moulru/files-manager/web"
)

// port is the same on every computer, so that they can find each other.
const port = 8787

const usage = `Usage:
  files-manager setup [--name <name>] <folder>...   choose the folders to share
  files-manager run                                 share them
  files-manager status                              print the settings and Tailscale state as JSON
  files-manager connect                             start Tailscale and connect it
`

type config struct {
	Name    string   `json:"name"`
	Folders []string `json:"folders"`
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	base, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	file := filepath.Join(base, "files-manager", "config.json")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	switch os.Args[1] {
	case "setup":
		err = setup(ctx, file, os.Args[2:])
	case "run":
		if len(os.Args) > 2 && os.Args[2] == "--with-app" {
			ctx = untilInputCloses(ctx)
		}
		err = run(ctx, file)
	case "status":
		err = status(file)
	case "connect":
		if len(os.Args) > 2 && os.Args[2] == "--with-app" {
			ctx = untilInputCloses(ctx)
		}
		err = tailnet.Connect(ctx)
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		log.Fatal(err)
	}
}

func setup(ctx context.Context, file string, args []string) error {
	host, _ := os.Hostname()
	f := flag.NewFlagSet("setup", flag.ExitOnError)
	name := f.String("name", strings.TrimSuffix(host, ".local"), "name shown for this computer")
	f.Parse(args)
	s, err := share.New(f.Args())
	if err != nil {
		return err
	}
	network, err := new(tailnet.Client).Network()
	if err != nil {
		return err
	}
	c := config{Name: *name}
	for _, folder := range s.Folders() {
		c.Folders = append(c.Folders, folder.Path)
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(file, b, 0o600); err != nil {
		return err
	}
	if err := tailnet.Serve(ctx, port); err != nil {
		return fmt.Errorf("tailscale serve: %w", err)
	}
	fmt.Printf("\nOnly devices signed in to Tailscale as %s can open:\n  https://%s:%d\n", network.Owner, network.Host, port)
	return nil
}

func readConfig(file string) (c config, err error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("%s: %w", file, err)
	}
	return c, nil
}

// status tells the desktop app what is set up and what is still missing.
func status(file string) error {
	c, err := readConfig(file)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	out := struct {
		config
		Owner   string `json:"owner"`
		URL     string `json:"url"`
		HTTPS   bool   `json:"https"`
		Problem string `json:"problem"`
	}{config: c}
	network, err := new(tailnet.Client).Network()
	switch {
	case err == nil:
		out.Owner, out.URL, out.HTTPS = network.Owner, fmt.Sprintf("https://%s:%d", network.Host, port), network.HTTPS
	case errors.Is(err, tailnet.ErrNotInstalled):
		out.Problem = "not-installed"
	case errors.Is(err, tailnet.ErrStarting):
		out.Problem = "starting"
	case errors.Is(err, tailnet.ErrStopped):
		out.Problem = "stopped"
	case errors.Is(err, tailnet.ErrSignedOut):
		out.Problem = "signed-out"
	case errors.Is(err, tailnet.ErrUnapproved):
		out.Problem = "unapproved"
	case errors.Is(err, tailnet.ErrTagged):
		out.Problem = "tagged"
	case errors.Is(err, tailnet.ErrNoDNS):
		out.Problem = "no-dns"
	default:
		out.Problem = "not-running"
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}

// untilInputCloses ends with the desktop app, even if the app crashes.
func untilInputCloses(ctx context.Context) context.Context {
	ctx, cancel := context.WithCancel(ctx)
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		cancel()
	}()
	return ctx
}

func run(ctx context.Context, file string) error {
	c, err := readConfig(file)
	if errors.Is(err, fs.ErrNotExist) {
		return errors.New("not set up yet; run files-manager setup first")
	} else if err != nil {
		return err
	}
	// An unplugged drive must not take the other folders down with it.
	var found []string
	for _, folder := range c.Folders {
		if st, err := os.Stat(folder); err != nil || !st.IsDir() {
			log.Printf("skipping %s: not available", folder)
			continue
		}
		found = append(found, folder)
	}
	s, err := share.New(found)
	if err != nil {
		return err
	}
	jobs := transfer.New(s, transfer.NewClient(), filepath.Join(filepath.Dir(file), "jobs.json"))
	network := new(tailnet.Client).Network
	address := front.New(front.Config{Dir: filepath.Dir(file), Port: port, Network: network, Client: transfer.NewClient(), Open: tsfront.Open})
	h := node.Handler(node.Config{Name: c.Name, Port: port, Share: s, Jobs: jobs, Front: address, Web: web.Files(), Network: network})
	ctx, cancel := context.WithCancel(ctx)
	left := make(chan struct{})
	go func() {
		defer close(left)
		address.Run(ctx, h)
	}()
	defer func() {
		cancel()
		<-left
	}()
	srv := &http.Server{
		// Only Tailscale Serve, on this computer, may connect. It identifies the visitor.
		Addr:              fmt.Sprintf("127.0.0.1:%d", port),
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		srv.Close()
	}()
	log.Printf("sharing %s", strings.Join(found, ", "))
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
