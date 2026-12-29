package tailnet

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Connect starts Tailscale and connects this computer. If the owner has to sign
// in, Tailscale prints a link and this waits until that is done.
func Connect(ctx context.Context) error {
	_, err := read()
	startApp(ctx, errors.Is(err, ErrNotRunning))
	for start := time.Now(); errors.Is(err, ErrNotRunning) || errors.Is(err, ErrStarting); _, err = read() {
		if time.Since(start) > 20*time.Second {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
	if !errors.Is(err, ErrStopped) && !errors.Is(err, ErrSignedOut) {
		return err
	}
	c := command(ctx, "up") // without flags, this keeps the owner's settings
	hideWindow(c)
	c.Stdout, c.Stderr = os.Stdout, os.Stderr
	return c.Run()
}

// startApp opens Tailscale's own app, unless it runs already. On Windows, the
// connection ends with it.
func startApp(ctx context.Context, off bool) {
	switch {
	case runtime.GOOS == "windows":
		cli, err := exec.LookPath(command(ctx).Path)
		if err != nil {
			return
		}
		app := filepath.Join(filepath.Dir(cli), "tailscale-ipn.exe")
		if _, err := os.Stat(app); err != nil {
			return
		}
		list := exec.CommandContext(ctx, "tasklist", "/NH", "/FI", "IMAGENAME eq tailscale-ipn.exe")
		hideWindow(list)
		if out, err := list.Output(); err != nil || !strings.Contains(string(out), "tailscale-ipn") {
			_ = exec.Command(app).Start() // stays open after this program
		}
	case runtime.GOOS == "darwin" && off:
		_ = exec.CommandContext(ctx, "open", "-g", "-a", "Tailscale").Run()
	}
}
