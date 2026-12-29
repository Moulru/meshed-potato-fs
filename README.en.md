# Meshed Potato FS

[한국어](README.md) · **English**

**Meshed Potato FS is a free file manager that shows the files of all your computers and your NAS in one window.** You can also open and download the files of your PC from your phone. It connects your own devices directly over [Tailscale](https://tailscale.com), without cloud storage or port forwarding. The interface is in Korean.

**[Download](https://github.com/Moulru/meshed-potato-fs/releases/latest)** (Windows, Mac)

![Meshed Potato FS with the folders of two computers on the left and files on the right](docs/screenshot.png)

## Features

- See the shared folders of every computer that is on, in one list
- Open, search, download, upload, rename and delete files
- Copy and move files straight between computers, and resume after a break
- Open videos in your player without downloading them
- Use it in the browser on iPhone, iPad and Android
- One web address that opens whichever computer is on

## How it works and security

![Diagram: a typical cloud goes through a server, while Meshed Potato FS connects your own devices directly inside Tailscale](docs/structure.en.png)

- **Closed to the internet**: It opens only inside your private Tailscale network. No address or port can be reached from the internet, so outsiders have no way in to probe for vulnerabilities.
- **Only your devices**: Every request is checked to come from a device in the same Tailscale account. There is no extra password to create or leak.
- **End-to-end encryption**: All traffic between devices is encrypted. Even when a direct connection isn't possible and a relay is used, [Tailscale can't read it](https://tailscale.com/blog/how-tailscale-works).
- **No cloud storage**: Files stay on your devices, so a breach of someone else's server can't expose them.
- **Only the folders you choose**: Files outside the shared folders can't be reached.

Your Tailscale account is the key, so turn on two-factor authentication for the account you sign in with.

## Install

1. Install [Tailscale](https://tailscale.com/download) and sign in. Use the same account on every device.
2. Download and install the [latest release](https://github.com/Moulru/meshed-potato-fs/releases/latest).
   - Windows: `MeshedPotatoFS-win-x64.exe`. If a warning appears, choose **More info → Run anyway**.
   - Mac (Apple silicon): `MeshedPotatoFS-mac-arm64.dmg`. Open it once, then choose **System Settings → Privacy & Security → Open Anyway**.
3. Choose the folders to share in the window that opens, and save. If a button asks you to turn on HTTPS, press it.
4. Install it on your other computers the same way. They appear in the list by themselves.

### Phones and tablets

1. On a computer, choose **설정 (Settings) → 웹주소 (Web address) → 만들기 (Create)** and approve it in Tailscale. This is needed only once.
2. Install Tailscale on the phone and sign in to the same account.
3. Open `https://files.<tailnet name>.ts.net` in the browser. Add it to the home screen to use it like an app.

### Linux and NAS

Build it on a computer with Go, Node.js and Bash. For ARM devices use `linux-arm64` instead of `linux-x64`.

```bash
scripts/build.sh linux-x64
```

Copy `bin/linux-x64/files-manager` to the device, which needs Tailscale, and run it.

```bash
./files-manager setup --name "NAS" /volume1/video
./files-manager run
```

## Use

| To | Do this |
| --- | --- |
| Select several files | Click with Ctrl or Shift. On a phone, hold a file |
| Copy or move | Ctrl+C, Ctrl+X, Ctrl+V, or drag. Dragging copies to another computer and moves within the same one |
| Upload | Press **추가 (Add)**, or drag files into the window |
| Open a video directly | **앱으로 열기 (Open with an app)**, read-only |
| Change shared folders | **설정 (Settings) → 이 PC (This PC) → 관리 (Manage)** |
| Set a background | **설정 (Settings) → 배경 (Background)** |
| Quit | Right-click the tray or menu bar icon and choose **종료 (Quit)**. Closing the window keeps sharing |

- Files of a computer that is off can't be seen.
- Deleted files go to the trash of their computer. On a NAS or network drive without one, they go to `휴지통 (Meshed Potato FS)` in the shared folder.
- When the web address expires, usually after 180 days, approve it again in **설정 → 웹주소**.
- If you lose a device, remove it in the [Tailscale machine list](https://login.tailscale.com/admin/machines).
