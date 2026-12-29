# Meshed Potato FS

**한국어** · [English](README.en.md)

**Meshed Potato FS는 집과 회사의 PC, 노트북, NAS에 있는 파일을 한 화면에서 보고 옮기는 무료 파일 관리자입니다.** 휴대폰에서도 PC 파일을 열고 내려받을 수 있습니다. 클라우드에 올리거나 포트를 열 필요 없이 [Tailscale](https://tailscale.com)로 내 기기끼리 직접 연결합니다.

**[내려받기](https://github.com/Moulru/meshed-potato-fs/releases/latest)** (Windows, Mac)

![PC 두 대의 폴더가 왼쪽 목록에 있고 오른쪽에 파일이 보이는 Meshed Potato FS 화면](docs/screenshot.png)

## 기능

- 켜져 있는 모든 PC의 공유 폴더를 한 목록에서 보기
- 파일 열기, 찾기, 내려받기, 올리기, 이름 바꾸기, 삭제
- PC에서 다른 PC로 직접 복사하고 이동, 끊기면 이어받기
- 내려받지 않고 동영상을 재생기에서 바로 열기
- iPhone, iPad, Android에서는 브라우저로 사용
- 어느 PC가 켜져 있어도 열리는 웹주소

## 작동 방식과 보안

![일반 클라우드는 서버를 거치고, Meshed Potato FS는 Tailscale 안에서 내 기기끼리 직접 연결하는 구성도](docs/structure.png)

- **외부 접속 차단**: Tailscale 사설망 안에서만 열립니다. 인터넷에서 접속할 수 있는 주소나 포트가 없어, 외부에서 취약점을 찾아 공격할 입구가 없습니다.
- **내 기기만 접속**: 요청마다 같은 Tailscale 계정의 기기인지 확인합니다. 따로 만들거나 유출될 비밀번호가 없습니다.
- **종단 간 암호화**: 기기 사이의 통신은 모두 암호화됩니다. 직접 연결이 안 돼 중계를 거쳐도 [Tailscale은 내용을 볼 수 없습니다](https://tailscale.com/blog/how-tailscale-works).
- **클라우드에 저장하지 않음**: 파일은 내 기기에만 있어, 외부 서버 유출 사고로 새어 나갈 일이 없습니다.
- **고른 폴더만 공유**: 공유한 폴더 밖의 파일에는 접근할 수 없습니다.

Tailscale 계정이 곧 열쇠이므로, 로그인에 쓰는 계정에 2단계 인증을 켜 두세요.

## 설치

1. PC에 [Tailscale](https://tailscale.com/download)을 설치하고 로그인합니다. 모든 기기에서 같은 계정을 씁니다.
2. [최신 릴리즈](https://github.com/Moulru/meshed-potato-fs/releases/latest)에서 파일을 받아 설치합니다.
   - Windows: `MeshedPotatoFS-win-x64.exe`. 경고가 나오면 **추가 정보 → 실행**을 누릅니다.
   - Mac(Apple Silicon): `MeshedPotatoFS-mac-arm64.dmg`. 한 번 연 뒤 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 누릅니다.
3. 처음 열리는 창에서 공유할 폴더를 고르고 저장합니다. HTTPS를 켜라는 버튼이 나오면 누릅니다.
4. 다른 PC에도 똑같이 설치하면 자동으로 목록에 나타납니다.

### 휴대폰과 태블릿

1. PC의 **설정 → 웹주소 → 만들기**를 누르고 Tailscale에서 승인합니다. 처음 한 번만 하면 됩니다.
2. 휴대폰에 Tailscale을 설치하고 같은 계정으로 로그인합니다.
3. 브라우저에서 웹주소 `https://files.<tailnet 이름>.ts.net`을 엽니다. 홈 화면에 추가하면 앱처럼 쓸 수 있습니다.

### Linux와 NAS

Go, Node.js, Bash가 있는 컴퓨터에서 빌드합니다. ARM 기기는 `linux-x64` 대신 `linux-arm64`를 씁니다.

```bash
scripts/build.sh linux-x64
```

`bin/linux-x64/files-manager`를 Tailscale이 설치된 기기로 옮겨 실행합니다.

```bash
./files-manager setup --name "NAS" /volume1/video
./files-manager run
```

## 사용법

| 하고 싶은 일 | 방법 |
| --- | --- |
| 여러 개 고르기 | Ctrl 또는 Shift를 누르고 클릭. 휴대폰은 길게 누르기 |
| 복사, 이동 | Ctrl+C, Ctrl+X, Ctrl+V 또는 끌어다 놓기. 다른 PC로 끌면 복사, 같은 PC 안에서는 이동 |
| 올리기 | **추가**를 누르거나 탐색기의 파일을 창에 끌어다 놓기 |
| 동영상 바로 열기 | 파일의 **앱으로 열기**. 읽기 전용 |
| 공유 폴더 바꾸기 | **설정 → 이 PC → 관리** |
| 배경 이미지 넣기 | **설정 → 배경** |
| 프로그램 끄기 | 트레이(Mac은 메뉴 막대) 아이콘을 우클릭하고 **종료**. 창만 닫으면 계속 공유 |

- 꺼진 PC의 파일은 볼 수 없습니다.
- 삭제한 파일은 그 PC의 휴지통으로 갑니다. 휴지통이 없는 NAS나 네트워크 드라이브에서는 공유 폴더 안의 `휴지통 (Meshed Potato FS)`로 갑니다.
- 웹주소가 만료되면(보통 180일) **설정 → 웹주소**에서 다시 승인합니다.
- 기기를 잃어버리면 [Tailscale 기기 목록](https://login.tailscale.com/admin/machines)에서 제거하세요.
