package share

import (
	"errors"
	"io/fs"
	"path/filepath"
	"syscall"
	"unsafe"
)

const (
	errDiskFull = syscall.Errno(112) // ERROR_DISK_FULL
	errInUse    = syscall.Errno(32)  // ERROR_SHARING_VIOLATION
)

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	getVolumePath    = kernel32.NewProc("GetVolumePathNameW")
	getVolumeName    = kernel32.NewProc("GetVolumeNameForVolumeMountPointW")
	getDriveType     = kernel32.NewProc("GetDriveTypeW")
	regGetValue      = syscall.NewLazyDLL("advapi32.dll").NewProc("RegGetValueW")
	shFileOperation  = syscall.NewLazyDLL("shell32.dll").NewProc("SHFileOperationW")
	errNoRecycleBin  = errors.New("the recycle bin can't hold this")
	unknownBinHolds  = uint32(1024) // MB, until Windows has written the real size
	recycleBinConfig = `Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\`
)

// systemTrash moves a file or folder to the Recycle Bin. Windows deletes for
// good, without a word, what the bin can't hold, so that is refused here.
func systemTrash(name string) error {
	p, err := syscall.UTF16FromString(name)
	if err != nil {
		return err
	}
	const fixedDrive = 3
	var volume, id [syscall.MAX_PATH + 1]uint16
	if ok, _, err := getVolumePath.Call(ptr(&p[0]), ptr(&volume[0]), uintptr(len(volume))); ok == 0 {
		return err
	}
	if kind, _, _ := getDriveType.Call(ptr(&volume[0])); kind != fixedDrive {
		return errNoRecycleBin
	}
	if ok, _, err := getVolumeName.Call(ptr(&volume[0]), ptr(&id[0]), uintptr(len(id))); ok == 0 {
		return err
	}
	// The ID looks like \\?\Volume{guid}\, and the setting is named {guid}.
	guid := syscall.UTF16ToString(id[:])
	if len(guid) < 12 {
		return errNoRecycleBin
	}
	key := recycleBinConfig + guid[10:len(guid)-1]
	if off, ok := setting(key, "NukeOnDelete"); ok && off != 0 {
		return errNoRecycleBin
	}
	holds, ok := setting(key, "MaxCapacity")
	if !ok {
		holds = unknownBinHolds
	}
	var size int64
	err = filepath.WalkDir(name, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if st, err := d.Info(); err == nil && !d.IsDir() {
			size += st.Size()
		}
		return nil
	})
	if err != nil {
		return err
	}
	if size >= int64(holds)<<20 {
		return errNoRecycleBin
	}

	const (
		foDelete       = 3
		silent         = 0x0004
		noConfirmation = 0x0010
		allowUndo      = 0x0040
		noErrorUI      = 0x0400
	)
	op := struct {
		hwnd    uintptr
		do      uint32
		from    *uint16
		to      *uint16
		flags   uint16
		aborted int32
		names   uintptr
		title   *uint16
	}{do: foDelete, from: &append(p, 0)[0], flags: silent | noConfirmation | allowUndo | noErrorUI}
	if code, _, _ := shFileOperation.Call(uintptr(unsafe.Pointer(&op))); code != 0 {
		return syscall.Errno(code)
	}
	if op.aborted != 0 {
		return errNoRecycleBin
	}
	return nil
}

func setting(key, name string) (value uint32, ok bool) {
	const dword = 0x10
	k, _ := syscall.UTF16PtrFromString(key)
	n, _ := syscall.UTF16PtrFromString(name)
	size := uint32(4)
	code, _, _ := regGetValue.Call(uintptr(syscall.HKEY_CURRENT_USER), ptr(k), ptr(n), dword, 0,
		uintptr(unsafe.Pointer(&value)), uintptr(unsafe.Pointer(&size)))
	return value, code == 0
}

func ptr(p *uint16) uintptr { return uintptr(unsafe.Pointer(p)) }
