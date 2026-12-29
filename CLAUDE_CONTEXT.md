# Meshed Potato FS 맥락

0.4.0까지의 이름은 Files Manager. 업데이트가 이어지도록 일부러 남긴 옛 이름: `appId`, 패키지 이름과 설정 폴더 `files-manager`, Windows 실행 파일 `Files Manager.exe`(설치 프로그램이 실행 중인 앱을 찾고, 자동 실행 등록이 이 경로를 가리킴), 앱 데이터 폴더 `Files Manager`(`desktop/main.js`), 이전 휴지통 이름(`oldTrash`), Go 모듈 경로. 바꾸지 말 것.

내 기기끼리 Tailscale로 직접 연결해 파일을 보고 옮기는 개인용 프로그램. 중앙 서버 없음. 기능, 설치, 사용법은 `README.md` 참고.

## 구조
- `internal/tailnet`: 설치된 Tailscale에서 내 계정과 기기 목록을 읽음.
- `internal/node`: 접근을 확인하고 화면과 API를 제공. `/api/events` 연결 하나로 상태를 알림.
- `internal/front`: 웹주소를 한 번에 한 PC만 맡게 함. `tsfront`는 프로그램 안에서 도는 작은 Tailscale 기기.
- `internal/share`: 공유 폴더 안의 파일만 읽고 바꿈.
- `internal/transfer`: 다른 PC에서 파일을 가져옴. 끊기면 이어받음.
- `web`: 화면(React). `desktop`: 창, 트레이, 설정(Electron).
- 빌드: `web`과 `desktop`에서 `npm ci` 뒤 `scripts/build.sh`, 이어 `desktop`에서 `npm run dist`. Go를 직접 빌드할 때는 `scripts/tags`의 태그가 필요하고, 없으면 웹주소가 동작하지 않음.

## 규칙
- main에서만 작업. 브랜치와 GitHub Actions를 쓰지 않음. 빌드와 테스트는 내 컴퓨터에서.
- 로컬 개발 중에는 commit, push, 릴리즈를 하지 않음. 모두 끝난 뒤 한 번에 진행.
- 릴리즈는 최신 버전만 남김.
- 저장소: `Moulru/meshed-potato-fs`. 검색과 AI 검색용 글은 `README.md`(한국어), `README.en.md`(영어), `llms.txt`이며 기능이 바뀌면 셋을 함께 고침. 사용자 결정(2026-12-29): 기능, 설치법, 사용법 위주로 짧게 쓰고 이전 버전 이야기는 적지 않음. 공개를 전제로 하므로 개인 정보, 기기 이름, 실제 tailnet 주소를 적지 않음.
- 관리자 권한, 드라이버, 화면 캡처, 입력 제어, 불필요한 부가기능 금지. 보안 때문에 사용이 복잡해지면 안 됨.

## 개발 환경 (Windows)
- Go 1.27.5: `%USERPROFILE%\sdk\go1.27.5\go\bin`. PATH에는 없음. `npm run dev`는 스스로 찾고, `go`나 `npm test`를 직접 쓸 때는 PATH에 추가해야 함.
- `cd desktop && npm run dev`: 실제 앱 창 + 가상 PC 두 대. Tailscale 불필요.
  - `web` 저장 → 화면 새로고침(약 0.5초). Go나 `desktop` 저장 → 앱 재시작(약 2.5초).
  - 입력: `2` PC 2 끄기/켜기, `s` 느린 전송(약 5MB/s), `q` 끝내기.
  - 데이터는 `bin/sim`(git 제외). `scripts/build.sh`는 `bin`을 통째로 지움.
  - 포트 8788이라 실제 앱(8787)과 함께 실행 가능. 뒤에 붙인 인자는 Electron으로 전달(`-- --remote-debugging-port=9333`).
  - 외부 프로그램에는 `http://127.0.0.1:8789`(PC 1), `8790`(PC 2) 주소를 넘김. 가상 PC 이름은 브라우저만 해석함.
  - 한계: 설정 저장은 안 됨. PC 2를 꺼도 PC 2 자신이 받는 작업은 멈추지 않음. 실제 Tailscale 인증과 HTTPS 인증서는 확인하지 못함.
- 코드: `desktop/dev/run.mjs`(감시와 재빌드), `desktop/dev/main.js`(앱 시작), `desktop/dev/sim`(가상 PC).

## 테스트
- 사용자 요청(2026-12-28): 이후 테스트는 코드로만 진행. 창이나 재생기를 띄우는 `npm run dev`와 `HIDDEN` 없는 `npm test`는 쓰지 않음.
- `cd desktop && npm run test:ui`: 창 없는 Edge와 가상 PC로 화면 확인(먼저 `web` 빌드). `SHOTS=폴더`로 사진 저장. 8788~8790 포트를 쓰므로 `npm run dev`는 꺼야 함.
- `HIDDEN=1 npm test`: 실제 Electron을 화면 표시 없이 실행(`test/hidden.js`). Windows에서는 `FAKE`에 `-ldflags -H=windowsgui`로 빌드한 `test/fake`를 줘야 콘솔 창이 뜨지 않음.
- `go test -tags "$(cat scripts/tags)" ./internal/...`. 태그 없이 돌리면 `tsfront` 시험은 건너뜀.
- `cd desktop && npm test`: 먼저 `web`에서 `npm run build`, 이어 루트에서 `go build -tags "$(cat scripts/tags)" -o bin/dev/files-manager.exe .` 필요. 8787 포트를 쓰므로 실제 앱은 꺼야 함.
- `DRAG=1 npm test`: 탐색기로 끌기까지 확인. 1분쯤 마우스를 직접 움직임.

## 상태 (2026-12-29, 0.5.0)
1. 켜진 PC 표시, 보기, 다운로드: 구현됨
2. PC 간 복사와 이동, 이어받기: 구현됨. 가상 PC에서 복사, 끊김, 이어받기 확인
3. 올리기, 새 폴더, 이름 바꾸기, 삭제: 구현됨
4. 창에서 탐색기로 끌기: 수정됨, 직접 확인 남음
5. 전용 앱에서 파일 바로 열기: 1단계 구현됨(아래). 2단계 읽기 전용 WebDAV는 보류
6. PC 깨우기, 절전, 잠금: 미구현
7. 트레이 종료와 재연결: 구현됨
8. 웹주소(`https://files.<tailnet>.ts.net`): 구현됨(아래). 실제 Tailscale에서 승인, 인증서, 강제 종료 뒤 이어받기(약 15초, 한 PC에서 설정 폴더 두 개로) 확인. 실제 PC 두 대 사이는 확인 남음
9. 설정에서 Tailscale 상태 확인과 연결 돕기: 구현됨. `internal/tailnet/connect.go`가 Tailscale 앱을 켜고 `tailscale up`을 실행. 가짜 Tailscale로만 확인

### 웹주소 (이전 이름: 하나의 주소)
- 왼쪽 목록에서는 `files`, `files-숫자` 기기를 숨김(`web/src/devices.ts`의 `sharedName`). 프로그램이 응답하면 진짜 PC로 보고 표시함.
- 0.3.0 이하인 PC는 키를 넘겨주지 못해, 다른 PC에서 새로 만들면 `files-1`이 생김. 모두 새 버전이 되면 먼저 만든 키 하나로 합쳐짐(실제 PC 두 대로는 확인 전).
- 사용자 결정(2026-12-28): 외부에 아무것도 올리지 않고 Tailscale 안에서 주소 하나를 자동으로 만듦.
- `internal/front/front.go`: 5초마다 다른 PC에 `/api/address`를 물어 한 대만 맡음. 맡을 때마다 `term`이 커지고, 둘이 맡으면 큰 쪽이 남음. 키(`Key`)는 `/api/address/key`로 받아 `address.json`에 저장. 인증서도 키에 들어 있어 다시 발급하지 않음.
- 같은 키를 두 대가 동시에 쓰면 둘 다 끊김(모의 Tailscale에서 확인). 그래서 반드시 한 대만 맡아야 함.
- `internal/front/tsfront`: tsnet. 새 담당이 먼저 기기들에 ping을 보내지 않으면 최대 15초 동안 끊김.
- 태그 없이 tsnet을 켜면 모든 네트워크 주소에서 듣기 때문에 Windows 방화벽 창이 뜸. 새 기능을 쓸 때 `Get-NetTCPConnection`으로 127.0.0.1만 듣는지 확인할 것.
- 트래픽은 Tailscale 중계로 다님. 파일은 각 PC 주소로 직접 받으므로 화면만 지나감.

### 앱으로 열기
- 주소: `GET /files/{폴더 ID}/{경로}`(`share.Address`). 읽기 전용, Range 지원, 접근 확인은 다른 API와 같음.
- 화면: `web/src/programs.ts`. 앱은 `window.open`을 `desktop/main.js`가 가로채 `desktop/programs.js`로 넘김. Android는 intent, iOS는 VLC와 Infuse 주소.
- 확장자별 프로그램은 앱 데이터의 `programs.json`에 저장.
- ffplay로 재생과 건너뛰기 확인. VLC, PotPlayer, 휴대폰은 확인 전.

### 화면 디자인과 조작 (2026-12-28 개편)
- 어두운 테마만. 차분한 레트로, 카세트 아이콘. 색과 간격은 `web/src/style.css` 맨 위 변수. 설정 창(`desktop/setup.css`)도 같은 값.
- 한 화면에 메뉴를 많이 두지 않음: 머리글은 찾기와 추가, 선택 막대는 열기·다운로드·⋯만. 버튼끼리 붙지 않게 함(`test:ui`가 검사).
- 모든 기능은 82% 어두운 바탕(`--panel`) 위에 있어 흰 배경에서도 대비 4.5:1 이상. `test:ui`가 계산함.
- `Layer.tsx`: 열리는 모든 것(메뉴, 질문, 전송, 설정)의 공통 틀. 바깥 누르기, Esc, 뒤로 가기, 아래로 밀기로 닫힘. `Menu.tsx`, `Dialog.tsx`가 이것을 씀.
- `input.ts`: 휴대폰 키보드 내리기와 뒤로 가기. iPhone에서는 연 창마다 방문 기록을 하나씩 두므로, 폴더 이동은 `location.hash` 대신 `visit()`을 써야 함.
- `background.ts`: 배경은 IndexedDB, 위치와 어둡기는 localStorage에 기기별 저장. 긴 변 3840px 초과는 줄여서 저장.
- `bridge.ts` ↔ `desktop/page.js` ↔ `desktop/main.js`: 화면이 앱에 할 수 있는 일은 다운로드 상태·취소·폴더 열기와 설정 창 열기뿐. 공유 폴더는 로컬 설정 창에서만 바꿈.
- 글꼴: `desktop/pretendard.woff2` 하나를 웹 빌드도 함께 씀. 아이콘은 `cd desktop && node dev/icons.mjs`로 다시 만듦.
- 확인 전: 실제 휴대폰의 키보드 움직임, iPhone과 Android의 뒤로 가기.
