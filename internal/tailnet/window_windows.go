package tailnet

import (
	"os/exec"
	"syscall"
)

// hideWindow stops a console window from flashing on every call.
func hideWindow(c *exec.Cmd) {
	const createNoWindow = 0x08000000
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}
