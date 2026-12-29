//go:build !windows && !darwin

package share

import (
	"errors"
	"syscall"
)

const (
	errDiskFull = syscall.ENOSPC
	errInUse    = syscall.EBUSY
)

// A NAS has no trash that a person could open from another computer.
func systemTrash(string) error { return errors.New("no trash") }
