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
- **Claude Code 상태줄 원클릭 자동 연결**
  - 액티비티바 Claude 카드의 **Claude 상태줄 자동 연결** 버튼(또는 명령 팔레트 `AI 사용량: Claude Code 상태줄 자동 연결`)을 누르면 확장 업데이트에도 깨지지 않는 고정 경로(`~/.cache/ai-usage-bar/hook/`)로 훅을 설치하고 `~/.claude/settings.json`에 안전하게 연결합니다.
- **에이전트 아이콘 · 도넛 링 · 반전 막대**
  - 상태바 아이콘 폰트(`assets/usage-bars.ttf`): `pill`(사용 막대), `leftPill`(남은 막대), `ring`(사용 도넛 링), `leftRing`(남은 도넛 링), `$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)`
  - 호버 툴팁 3가지 형태 지원: `bars`(막대), `rings`(도구별 이중 도넛 링), `table`(표)
- **한/영 자동 전환 및 크로스 플랫폼**: VS Code 언어 설정에 따라 한국어/영어로 자동 표시되며 macOS · Linux · Windows를 지원합니다.

## 템플릿 토큰 `{provider.구간.항목}`

| 자리 | 값 |
|:--|:--|
| `provider` | `claude`, `codex`(GPT), `gemini`, `agy3p`(Antigravity 타사 모델) |
| `구간` | `5h`, `weekly` |
| `항목` | `pill`(사용 막대), `leftPill`(남은 막대), `ring`(사용 도넛 링), `leftRing`(남은 도넛 링), `used`(사용 %), `left`(남음 %), `reset`(남은 시간), `resetAt`(리셋 시각), `bar`(사용 글자 막대), `leftBar`(남은 글자 막대) |
| 에이전트 아이콘 | `$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)` |

## 크로스플랫폼 우측 하단 플로팅 위젯 (macOS · Windows · Linux)

VS Code를 닫고 있을 때도 화면 오른쪽 아래에 동심원 3중 링 또는 슬림 미니 바를 띄워둘 수 있는 데스크톱 앱입니다. [GitHub Releases](https://github.com/ysh-note/ai-usage-bar/releases)에서 **macOS(`.dmg`) · Windows(`.exe`/`.msi`) · Linux(`.AppImage`/`.deb`)** 설치 파일을 바로 받을 수 있습니다.

- **Tauri v2** 기반 (`desktop-tauri/`) — ~5–8 MB 경량 네이티브 앱, Node.js 미설치 환경에서도 동작, VS Code 확장과 `~/.cache/ai-usage-bar/*.json` 캐시 공유
- 화면 우측 하단 반투명 글래스 **3중 링 오브** 또는 **슬림 미니 바** 모드 전환 (자유 드래그 + 위치·크기 기억)
- 클릭 시 리사이즈 가능한 확장 카드로 열리며 **Details / Customize** 탭 지원 (3개 링 슬롯별 도구·구간·색상 편집, `S/M/L` 크기, 투명도, 프리셋, 경고 기준, 핀 고정)
- macOS 메뉴바 / Windows·Linux 시스템 트레이 아이콘 지원
- macOS 전용 초경량 SwiftUI 빌드(`npm run build-desktop`, ~1.3 MB)도 함께 포함

> **macOS 안내 (무서명 오픈소스 빌드)**: GitHub Releases에서 받은 뒤 최초 실행이 차단되면 터미널에서 `xattr -cr /Applications/QuotaRings.app` 한 줄을 실행하세요.

## 터미널 확인 & 로컬 빌드

```sh
node bin/ai-usage.js                 # 지금 조회해서 표로 출력
node bin/ai-usage.js --cached        # 캐시만 출력
npm test                             # 테스트 실행
npm run build-font                   # 아이콘 폰트 재생성
npm run build-icon                   # 마켓플레이스 PNG 아이콘 재생성
npm run package                      # ai-usage-bar.vsix 생성
npm run install-ext                  # VS Code에 설치 (창 다시 로드 필요)
```

---

*비공식 커뮤니티 확장입니다. Anthropic, OpenAI, Google과 무관합니다.*
