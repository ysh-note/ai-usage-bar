# QuotaRings - AI Usage Bar (한국어 안내)

**Claude Code · Codex(GPT) · Antigravity(Gemini / 3P)** 사용 한도를 VS Code 하단 상태바와 액티비티바 패널에 원하는 형식으로 띄우는 확장입니다.
외부 의존 패키지와 빌드 단계가 없는 순수 JS로 작성되었고, 로그인 토큰이나 브라우저 쿠키를 읽지 않습니다.

![상태바 도넛 링](./docs/screenshots/statusbar-rings.png)

![상태바 막대와 툴팁](./docs/screenshots/statusbar-tooltip.jpg)

| 액티비티바 — 상세 정보 | 액티비티바 — 하단바 편집기 |
| :---: | :---: |
| <img src="./docs/screenshots/panel-details.jpg" alt="상세 정보 패널" width="320" /> | <img src="./docs/screenshots/panel-editor.jpg" alt="하단바 편집기" width="320" /> |

## 주요 기능

- **액티비티바 패널 (`상세 정보` · `하단바 편집`)**
  - **상세 정보**: 앱 아이콘과 통일된 실시간 동심원 3중 링 히어로 위젯 + 모든 도구의 5h/주간 사용률, 남은 %, 리셋 카운트다운 및 시각, 플랜/그룹 정보, **`막대: 사용량 ⇄ 남은 한도`** 원클릭 전환
  - **하단바 편집 & 프로필**: 내장 프리셋 14종(쿼터링 도넛 링, 잔여 막대, 아이콘 초간결 등) 원클릭 전환, 속성별 간편 편집기 + 직접입력 모드, 실시간 미리보기, **`사용⇄남음 반전`**
- **설정 없이 Claude 사용량 표시**: 공식 `claude` CLI로 5분마다 자동 조회합니다. 모델 토큰은 쓰지 않습니다([수집 방식](#claude-사용량-수집-방식)).
- **Claude Code 상태줄 원클릭 자동 연결 (선택, 즉시 갱신)**
  - 액티비티바 Claude 카드의 **Claude 상태줄 자동 연결** 버튼(또는 명령 팔레트 `AI 사용량: Claude Code 상태줄 자동 연결`)을 누르면 확장 업데이트에도 깨지지 않는 영구 사용자 데이터 폴더(`~/.local/share/ai-usage-bar/hook/`, Windows 는 `%LOCALAPPDATA%\ai-usage-bar\hook\`, 예전 `~/.cache` 설치는 자동 이전)로 훅을 설치하고 `~/.claude/settings.json`에 안전하게 연결합니다.
  - 연결하면 **터미널 `claude` CLI**가 응답할 때마다 사용량이 바로 갱신됩니다(기존에 켜둔 `claude` 세션은 재시작 필요). *참고: VS Code의 Claude 확장 GUI 패널에서는 Claude Code 자체가 `statusLine` 훅을 호출하지 않습니다. 이때는 5분 간격 CLI 자동 조회로 갱신됩니다.*
- **에이전트 아이콘 · 도넛 링 · 반전 막대**
  - 상태바 아이콘 폰트(`assets/usage-bars.ttf`): `pill`(사용 막대), `leftPill`(남은 막대), `ring`(사용 도넛 링), `leftRing`(남은 도넛 링), `$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)`
  - 호버 툴팁 3가지 형태 지원: `bars`(막대), `rings`(도구별 이중 도넛 링), `table`(표)
- **여러 창에서도 조용하게**: 모든 VS Code 창(과 데스크톱 앱)이 `~/.cache/ai-usage-bar/*.json` 을 함께 씁니다. CLI 를 조회하기 전에 source 별 잠금 파일(`codex.lock` / `agy.lock` / `claude.lock`, 원자적으로 생성하고 주인이 죽으면 45초 뒤 회수)을 잡고 `checkedAt` 을 기록하므로, 보통은 갱신 주기마다 한 프로세스만 각 CLI 를 조회하고 나머지는 그 결과를 읽습니다. 쓰기는 원자적이고, 늦게 끝난 실패가 더 새 성공 값을 덮지 않습니다. (수동 *새로고침* 은 다시 조회할 수 있습니다.) 상태바 템플릿에 없는 도구는 조회하지 않고, 설치되지 않은 CLI 는 *설치되지 않음* 으로 조용히 표시합니다.
- **한/영 자동 전환 및 크로스 플랫폼**: VS Code 언어 설정에 따라 한국어/영어로 자동 표시되며 macOS · Linux · Windows를 지원합니다.

## Claude 사용량 수집 방식

두 가지 방식을 함께 쓰며, 구간마다 더 새로운 값을 표시합니다.

| 방식 | 내용 | 갱신 시점 |
|:--|:--|:--|
| **CLI 자동 조회** (기본) | 공식 `claude` CLI: `claude -p '/usage' --output-format json --no-session-persistence` | 5분마다 |
| **`statusLine` 훅** (선택) | Claude Code 상태줄 훅(`claude-statusline.js`) | 터미널 `claude` 응답 직후 |

- 자동 조회는 **모델 토큰을 쓰지 않으며(0 토큰)**, 이 확장은 로그인 토큰이나 쿠키를 읽지 않습니다. Claude Code가 설치되어 있고 로그인되어 있으면 됩니다.
- `/usage` 를 일반 프롬프트로 처리하는 구버전 CLI는 감지해서, Claude Code를 업데이트할 때까지 자동 조회를 멈춥니다. 요청 제한(429)에 걸리면 15분 동안 쉽니다.
- 관련 설정
  - `aiUsage.claudeCliPoll`: CLI 자동 조회 사용 여부(기본 `true`). 끄면 훅이나 수동 새로고침으로만 갱신됩니다.
  - `aiUsage.claudeRefreshSeconds`: 자동 조회 주기(초, 기본 `300`, 최소 `120`). 너무 짧으면 요청 제한에 걸릴 수 있습니다.
  - `aiUsage.claudePath`: `claude` 실행 파일 경로. 비워 두면 자동으로 찾습니다.

> **원격(SSH · WSL · 컨테이너) 참고**: 확장은 내 컴퓨터(로컬)에서 실행되므로 로컬에 있는 CLI·로그인·Claude 훅을 사용합니다. 원격에만 설치된 `claude` 는 조회하지 않고, 원격에서 실행된 훅의 값도 로컬 캐시에 오지 않습니다. 사용량을 보려면 로컬에도 CLI를 설치하고 로그인하세요.

## 템플릿 토큰 `{provider.구간.항목}`

| 자리 | 값 |
|:--|:--|
| `provider` | `claude`, `codex`(GPT), `gemini`, `agy3p`(Antigravity 타사 모델) |
| `구간` | `5h`, `weekly` |
| `항목` | `pill`(사용 막대), `leftPill`(남은 막대), `ring`(사용 도넛 링), `leftRing`(남은 도넛 링), `used`(사용 %), `left`(남음 %), `reset`(남은 시간), `resetAt`(리셋 시각), `bar`(사용 글자 막대), `leftBar`(남은 글자 막대) |
| 에이전트 아이콘 | `$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)` |

## 크로스플랫폼 우측 하단 플로팅 위젯 (macOS · Windows · Linux)

VS Code를 닫고 있을 때도 화면 오른쪽 아래에 동심원 3중 링 또는 슬림 미니 바를 띄워둘 수 있는 데스크톱 앱입니다. [GitHub Releases](https://github.com/ysh-note/ai-usage-bar/releases)에서 **macOS(`.dmg`) · Windows(무설치 `portable.zip`) · Linux(`.AppImage`/`.deb`)** 앱을 바로 받을 수 있습니다.

- **Tauri v2** 기반 (`desktop-tauri/`) — ~5–8 MB 경량 네이티브 앱. Claude·Codex·Antigravity 사용량은 Rust 가 직접 조회하므로 **앱 자체는 Node.js 가 필요 없습니다**. VS Code 확장과 `~/.cache/ai-usage-bar/*.json` 캐시(와 같은 잠금 파일)를 공유합니다
- 화면 우측 하단 반투명 글래스 **3중 링 오브** 또는 **슬림 미니 바** 모드 전환 — 자유 드래그, **위치 기억**(모니터 배치가 바뀌면 보이는 화면 안으로 복원)과 펼친 카드 크기 기억. Linux Wayland 에서는 창 위치를 컴포지터가 정하므로 위치가 복원되지 않을 수 있습니다
- 클릭 시 리사이즈 가능한 확장 카드로 열리며 **Details / Customize** 탭 지원 (3개 링 슬롯별 도구·구간·색상 편집, `S/M/L` 크기, 투명도, 프리셋, 경고 기준, **Claude CLI 자동 조회(5분)** 켜기/끄기, 핀 고정)
- **Details 의 Claude 카드에서 Claude Code 훅 원클릭 연결** (VS Code 확장과 같은 안전한 설치·`settings.json` 백업, 확장 없이도 동작). Claude 사용량은 `claude` CLI로 5분마다 자동 조회하므로 훅은 선택 사항입니다. 훅은 **Claude Code 가 Node.js 로 실행하는** 작은 스크립트라서, 훅을 쓸 때만 Node.js 가 필요합니다
- **한국어 / 영어 화면** (자동 감지, Customize 에서 직접 선택 가능)
- macOS 메뉴바 / Windows·Linux 시스템 트레이 아이콘 (보이기/숨기기, 위치 초기화 등). 트레이가 믿을 만하지 않은 Linux 데스크톱에서는 위젯을 잃어버리지 않도록 *숨기기* 를 끕니다

**macOS 전용 네이티브 SwiftUI 빌드** (`desktop/`, `npm run build-desktop`, ~2 MB, macOS 13 이상): 더 가벼운 macOS 전용 대안입니다. Tauri 앱과 달리 **Node.js 가 필요합니다** — 사용량 새로고침과 Claude 훅 설치를 앱에 포함된 보조 스크립트를 `node` 로 실행해 처리합니다(Homebrew, Volta, nvm, fnm, 로그인 셸 순으로 찾음).

> **macOS 안내 (무서명 오픈소스 빌드)**: GitHub Releases에서 받은 뒤 최초 실행이 차단되면 터미널에서 `xattr -cr /Applications/QuotaRings.app` 한 줄을 실행하세요.

## 터미널 확인 & 로컬 빌드

```sh
node bin/ai-usage.js                 # 지금 조회해서 표로 출력
node bin/ai-usage.js --source claude # 한 도구만 바로 조회 (codex | agy | claude)
node bin/ai-usage.js --auto          # 조회 주기가 지난 도구만 조회
node bin/ai-usage.js --cached        # 캐시만 출력
npm test                             # 테스트 실행
npm run build-font                   # 아이콘 폰트 재생성
npm run build-icon                   # 마켓플레이스 PNG 아이콘 재생성
npm run package                      # node + zip 만으로 ai-usage-bar.vsix 생성(메타데이터는 package.json 에서 읽음)
npm run install-ext                  # VS Code에 설치 (창 다시 로드 필요)
```

GitHub Actions(`.github/workflows/release.yml`)는 모든 push·PR 에서 macOS·Windows·Linux 로 JS 테스트와 Rust 테스트를 돌리고 SwiftUI 앱을 컴파일합니다. `v*` 태그(`package.json` 버전과 같아야 함)에서는 고정 버전 `@vscode/vsce` 로 VSIX 를, Tauri 로 설치 파일을 만들고, 모든 자산이 있는지 확인한 뒤에야 GitHub Release 를 게시합니다.

---

*비공식 커뮤니티 확장입니다. Anthropic, OpenAI, Google과 무관합니다.*
