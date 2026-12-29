package share

import (
	"context"
	"os/exec"
	"syscall"
	"time"
)

const (
	errDiskFull = syscall.ENOSPC
	errInUse    = syscall.EBUSY
)

// Asking the system, not Finder, needs no extra permission.
const trashScript = `function run(argv) {
	ObjC.import("Foundation");
	const url = $.NSURL.fileURLWithPath(argv[0]);
	if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, null, null)) throw new Error("no trash");
}`

func systemTrash(name string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "/usr/bin/osascript", "-l", "JavaScript", "-e", trashScript, name).Run()
}
