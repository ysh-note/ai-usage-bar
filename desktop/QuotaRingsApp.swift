import AppKit
import SwiftUI

// MARK: - Localization (en / ko)

enum AppLanguage: String, CaseIterable, Identifiable {
    case auto, en, ko
    var id: String { rawValue }
}

/// 화면 문구 키. L10n.table 의 switch 가 모든 키에 en/ko 두 문구를 강제한다.
enum LK {
    // tabs & header
    case details, customize, pinnedOpen, pinOpen, refreshNow, collapseHelp
    // footer
    case modeLeft, modeUsed, hide, quit, resizeHelp
    // time
    case justNow, ago, unitD, unitH, unitM
    // provider cards
    case noData, waitingClaude, waitingClaudePoll, claudeNoCli, noCache, left, used, staleNote, fallbackHelp
    case win5h, winDaily, winWeekly
    // errors (cache errorCode)
    case errNotInstalled, errInvalidPath, errTimeout, errCli, errParse, errNoData, errWrite, errUnknown
    case errRateLimited, errUnsupportedCli
    // refresh / node
    case nodeMissingTitle, nodeMissingBody, nodeMissingHelp, retry
    case helperMissing, refreshTimedOut, refreshLaunchFailed, refreshHelperFailed
    // claude hook
    case hookChecking, hookConnected, hookNotConfigured, hookOutdated, hookMissing, hookOther
    case hookInvalidJson, hookInvalidShape, hookNeedsNode, hookUnknown
    case hookOptional, hookPollNote
    case hookConnect, hookUpdate, hookReplace, hookWorking
    case hookConfirmTitle, hookConfirmBody, hookConfirmReplace, cancel
    case hookInstalled, hookInstalledBackup, hookFailed
    case reasonHasOther, reasonInvalidJson, reasonInvalidShape, reasonUnsafePath, reasonWriteFailed, reasonTimeout
    // customize
    case presets, presetDefault, preset5h, presetMiniBar, presetClaude
    case appearance, style, styleOrb, styleBar, size, opacity, alwaysOnTop
    case language, langAuto
    case ringSlots, ringOuter, ringMiddle, ringInner, slotOff
    case alertsPolling, warnDanger, warnHelp, dangerHelp, refreshInterval, resetAll
    case claudePollToggle, claudePollHelp
    // menu bar
    case menuTitle, remaining, usedWord, hideWidget, showWidget, customizeMenu
    case switchToBar, switchToOrb, switchToUsed, switchToRemaining, resetPosition, quitApp
}

struct L10n {
    let isKorean: Bool

    static func resolve(_ pref: AppLanguage) -> L10n {
        switch pref {
        case .en: return L10n(isKorean: false)
        case .ko: return L10n(isKorean: true)
        case .auto:
            let first = (Locale.preferredLanguages.first ?? "en").lowercased()
            return L10n(isKorean: first.hasPrefix("ko"))
        }
    }

    func callAsFunction(_ key: LK, _ args: String...) -> String {
        let pair = L10n.table(key)
        var s = isKorean ? pair.ko : pair.en
        for (i, a) in args.enumerated() {
            s = s.replacingOccurrences(of: "{\(i)}", with: a)
        }
        return s
    }

    /// lib/providers.js 의 ERROR_CODES 와 같은 코드.
    func errorText(_ code: String?) -> String? {
        guard let code, !code.isEmpty else { return nil }
        switch code {
        case "not_installed": return self(.errNotInstalled)
        case "invalid_path": return self(.errInvalidPath)
        case "timeout": return self(.errTimeout)
        case "cli_error": return self(.errCli)
        case "parse_error": return self(.errParse)
        case "no_data": return self(.errNoData)
        case "write_error": return self(.errWrite)
        case "rate_limited": return self(.errRateLimited)
        case "unsupported_cli": return self(.errUnsupportedCli)
        default: return self(.errUnknown)
        }
    }

    func windowLabel(_ name: String) -> String {
        switch name {
        case "5h": return self(.win5h)
        case "daily": return self(.winDaily)
        case "weekly": return self(.winWeekly)
        default: return name
        }
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    static func table(_ key: LK) -> (en: String, ko: String) {
        switch key {
        case .details: return ("Details", "상세")
        case .customize: return ("Customize", "사용자 설정")
        case .pinnedOpen: return ("Pinned open", "열린 채로 고정됨")
        case .pinOpen: return ("Pin open", "열린 채로 고정")
        case .refreshNow: return ("Refresh Now", "지금 새로고침")
        case .collapseHelp: return ("Collapse to mini widget (Esc)", "미니 위젯으로 접기 (Esc)")
        case .modeLeft: return ("Mode: Left ⇄", "표시: 남음 ⇄")
        case .modeUsed: return ("Mode: Used ⇄", "표시: 사용 ⇄")
        case .hide: return ("Hide", "숨기기")
        case .quit: return ("Quit", "종료")
        case .resizeHelp: return ("Drag to resize window", "드래그해 창 크기 조절")
        case .justNow: return ("just now", "방금")
        case .ago: return ("{0} ago", "{0} 전")
        case .unitD: return ("d", "일")
        case .unitH: return ("h", "시간")
        case .unitM: return ("m", "분")
        case .noData: return ("no data", "데이터 없음")
        case .waitingClaude: return ("Run `claude` in a terminal once to collect usage (Claude GUI extension does not trigger statusLine hooks).", "터미널에서 `claude` CLI를 한 번 실행해 응답을 받으면 수집됩니다 (GUI 확장에서는 훅이 호출되지 않습니다).")
        case .waitingClaudePoll: return ("Usage is read automatically through the claude CLI and will appear shortly.", "사용량은 claude CLI로 자동 조회하며 곧 표시됩니다.")
        case .claudeNoCli: return ("The claude CLI was not found, so usage cannot be read automatically. Install Claude Code to start.", "claude CLI를 찾을 수 없어 자동 조회할 수 없습니다. Claude Code를 설치하면 시작됩니다.")
        case .noCache: return ("No cached data yet", "아직 캐시된 데이터 없음")
        case .left: return ("Left", "남음")
        case .used: return ("Used", "사용")
        case .staleNote: return ("waiting for a fresh reading", "새 값 대기 중")
        case .fallbackHelp: return ("No data for the configured {0} window — showing {1} instead", "설정한 {0} 구간 데이터가 없어 {1} 값을 표시합니다")
        case .win5h: return ("5-Hour", "5시간")
        case .winDaily: return ("Daily", "일간")
        case .winWeekly: return ("Weekly", "주간")
        case .errNotInstalled: return ("CLI not installed", "CLI 미설치")
        case .errInvalidPath: return ("Configured CLI path is not usable", "설정한 CLI 경로를 쓸 수 없음")
        case .errTimeout: return ("CLI did not respond in time", "CLI 응답 시간 초과")
        case .errCli: return ("CLI error", "CLI 오류")
        case .errParse: return ("Could not read CLI output", "CLI 출력을 읽지 못함")
        case .errNoData: return ("CLI returned no usage data", "CLI 가 사용량을 돌려주지 않음")
        case .errWrite: return ("Could not save usage cache", "사용량 캐시 저장 실패")
        case .errUnknown: return ("Error", "오류")
        case .errRateLimited: return ("Too many requests; automatic checks pause for a while", "요청이 너무 많아 자동 조회를 잠시 쉽니다")
        case .errUnsupportedCli: return ("This claude CLI version cannot report usage without spending tokens; update Claude Code", "이 claude CLI 버전은 토큰을 쓰지 않고 사용량을 조회할 수 없습니다. Claude Code를 업데이트하세요")
        case .nodeMissingTitle: return ("Node.js not found", "Node.js를 찾을 수 없음")
        case .nodeMissingBody: return ("QuotaRings needs Node.js to refresh usage. Install it (e.g. `brew install node` or nodejs.org), then press Retry.", "사용량을 새로고침하려면 Node.js가 필요합니다. 설치한 뒤(예: `brew install node` 또는 nodejs.org) 다시 찾기를 누르세요.")
        case .nodeMissingHelp: return ("Node.js not found — usage cannot refresh", "Node.js 없음 — 사용량을 새로고침할 수 없음")
        case .retry: return ("Retry", "다시 찾기")
        case .helperMissing: return ("Bundled helper scripts are missing — reinstall QuotaRings.", "내장 헬퍼 스크립트가 없습니다 — QuotaRings를 다시 설치하세요.")
        case .refreshTimedOut: return ("Refresh timed out and was stopped.", "새로고침이 시간 안에 끝나지 않아 중단했습니다.")
        case .refreshLaunchFailed: return ("Could not start Node.js: {0}", "Node.js를 실행하지 못함: {0}")
        case .refreshHelperFailed: return ("The refresh helper failed (exit code {0}).", "새로고침 헬퍼가 실패했습니다(종료 코드 {0}).")
        case .hookChecking: return ("Checking Claude Code hook…", "Claude Code 훅 확인 중…")
        case .hookConnected: return ("Claude Code hook connected", "Claude Code 훅 연결됨")
        case .hookNotConfigured: return ("Claude Code statusLine hook is not connected yet.", "Claude Code 상태줄 훅이 아직 연결되지 않았습니다.")
        case .hookOutdated: return ("The Claude Code hook is outdated. Update it to keep usage in sync.", "Claude Code 훅이 예전 버전입니다. 업데이트하면 사용량이 계속 동기화됩니다.")
        case .hookMissing: return ("The Claude Code hook script is missing on disk.", "Claude Code 훅 스크립트 파일이 없습니다.")
        case .hookOther: return ("Another custom statusLine is configured in {0}.", "{0} 에 다른 statusLine 이 설정되어 있습니다.")
        case .hookInvalidJson: return ("{0} could not be parsed. Fix it, then retry.", "{0} 을 읽지 못했습니다. 고친 뒤 다시 시도하세요.")
        case .hookInvalidShape: return ("{0} is not a JSON object. Fix it, then retry.", "{0} 이 JSON 객체가 아닙니다. 고친 뒤 다시 시도하세요.")
        case .hookNeedsNode: return ("The Claude Code hook runs on Node.js. Install Node.js (`brew install node` or nodejs.org), press Retry, then Connect.", "Claude Code 훅은 Node.js로 실행됩니다. Node.js를 설치하고(`brew install node` 또는 nodejs.org) 다시 찾기를 누른 뒤 연결하세요.")
        case .hookUnknown: return ("Could not read the Claude Code hook status.", "Claude Code 훅 상태를 읽지 못했습니다.")
        case .hookOptional: return ("Optional: connect the Claude Code statusLine hook for instant updates after each response.", "선택 사항: Claude Code 상태줄 훅을 연결하면 응답할 때마다 바로 갱신됩니다.")
        case .hookPollNote: return ("Usage is still read automatically through the claude CLI.", "사용량은 claude CLI로 계속 자동 조회합니다.")
        case .hookConnect: return ("Connect Claude Code", "Claude Code 연결")
        case .hookUpdate: return ("Update Hook", "훅 업데이트")
        case .hookReplace: return ("Replace…", "교체…")
        case .hookWorking: return ("Working…", "처리 중…")
        case .hookConfirmTitle: return ("Replace the existing Claude Code statusLine?", "기존 Claude Code statusLine을 교체할까요?")
        // {0} 은 settings.json 경로. 명령({1})에 "{0}" 이 들어 있어도 바뀌지 않게 뒤에 치환한다.
        case .hookConfirmBody: return ("Current command:\n{1}\n\nA backup of settings.json will be saved to {0}.ai-usage-bar.bak.", "현재 명령:\n{1}\n\nsettings.json 백업은 {0}.ai-usage-bar.bak 에 저장됩니다.")
        case .hookConfirmReplace: return ("Replace", "교체")
        case .cancel: return ("Cancel", "취소")
        case .hookInstalled: return ("Connected. Usage now also updates right after each response from `claude` in a terminal (the GUI extension does not trigger statusLine hooks).", "연결했습니다. 이제 터미널의 `claude` CLI가 응답할 때마다 사용량이 바로 갱신됩니다 (GUI 확장은 훅 미호출).")
        case .hookInstalledBackup: return ("Connected (previous settings backed up to {0}).", "연결했습니다(이전 설정은 {0} 에 백업).")
        case .hookFailed: return ("Could not connect the Claude Code hook: {0}", "Claude Code 훅을 연결하지 못함: {0}")
        case .reasonHasOther: return ("another statusLine is configured", "다른 statusLine 이 설정되어 있음")
        case .reasonInvalidJson: return ("settings.json is not valid JSON", "settings.json 이 올바른 JSON 이 아님")
        case .reasonInvalidShape: return ("settings.json is not a JSON object", "settings.json 이 JSON 객체가 아님")
        case .reasonUnsafePath: return ("path contains characters that cannot be quoted safely", "경로에 안전하게 인용할 수 없는 글자가 있음")
        case .reasonWriteFailed: return ("could not write files", "파일을 쓰지 못함")
        case .reasonTimeout: return ("timed out", "시간 초과")
        case .presets: return ("Presets", "프리셋")
        case .presetDefault: return ("Default", "기본")
        case .preset5h: return ("5h All", "모두 5시간")
        case .presetMiniBar: return ("Mini Bar", "미니 바")
        case .presetClaude: return ("Claude", "Claude")
        case .appearance: return ("Floating Widget Appearance", "플로팅 위젯 모양")
        case .style: return ("Style", "스타일")
        case .styleOrb: return ("3-Ring Orb", "3중 링")
        case .styleBar: return ("Mini Bar", "미니 바")
        case .size: return ("Size", "크기")
        case .opacity: return ("Opacity {0}%", "불투명도 {0}%")
        case .alwaysOnTop: return ("Always on Top", "항상 위에")
        case .language: return ("Language", "언어")
        case .langAuto: return ("Auto", "자동")
        case .ringSlots: return ("Ring Slots (Outer → Inner)", "링 슬롯 (바깥 → 안쪽)")
        case .ringOuter: return ("Outer", "바깥")
        case .ringMiddle: return ("Middle", "가운데")
        case .ringInner: return ("Inner", "안쪽")
        case .slotOff: return ("Off", "끔")
        case .alertsPolling: return ("Alerts & Polling", "알림 & 새로고침")
        case .warnDanger: return ("Warn / Danger", "경고 / 위험")
        case .warnHelp: return ("Warn threshold (always below Danger)", "경고 기준 (항상 위험보다 낮음)")
        case .dangerHelp: return ("Danger threshold (always above Warn)", "위험 기준 (항상 경고보다 높음)")
        case .refreshInterval: return ("Refresh Interval", "새로고침 간격")
        case .claudePollToggle: return ("Claude CLI Auto-Poll (5m)", "Claude CLI 자동 조회(5분)")
        case .claudePollHelp: return ("Runs `claude -p /usage` every 5 minutes. No model tokens are spent.", "5분마다 `claude -p /usage` 를 실행합니다. 모델 토큰은 쓰지 않습니다.")
        case .resetAll: return ("Reset All to Defaults", "모두 기본값으로")
        case .menuTitle: return ("QuotaRings ({0})", "QuotaRings ({0})")
        case .remaining: return ("Remaining", "남음")
        case .usedWord: return ("Used", "사용")
        case .hideWidget: return ("Hide Floating Widget", "플로팅 위젯 숨기기")
        case .showWidget: return ("Show Floating Widget", "플로팅 위젯 보이기")
        case .customizeMenu: return ("Customize Widget...", "위젯 사용자 설정...")
        case .switchToBar: return ("Switch to Mini Bar", "미니 바로 전환")
        case .switchToOrb: return ("Switch to 3-Ring Orb", "3중 링으로 전환")
        case .switchToUsed: return ("Switch to Used %", "사용 %로 전환")
        case .switchToRemaining: return ("Switch to Remaining %", "남은 %로 전환")
        case .resetPosition: return ("Reset Position & Size", "위치·크기 초기화")
        case .quitApp: return ("Quit QuotaRings", "QuotaRings 종료")
        }
    }
}

// MARK: - Cache Models (~/.cache/ai-usage-bar/*.json)
// lib/providers.js 와 같은 계약:
//   { checkedAt, fetchedAt, error, errorCode, notInstalled, providers: { <id>: { windows: { <name>: { used, resetsAt, stale? } } } } }

// 한 항목이 깨져도(null, 숫자 대신 문자열, 객체가 아님…) 파일 전체를 버리지 않는다.
// lib/providers.js · providers.rs 처럼 잘못된 창/provider 만 건너뛴다.

/// 디코딩에 실패하면 value 가 nil 인 래퍼. 딕셔너리 값에 쓰고 compactMapValues 로 걸러 낸다.
struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}

extension KeyedDecodingContainer {
    /// 키가 없거나, null 이거나, 타입이 맞지 않으면 nil.
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(type, forKey: key)) ?? nil
    }

    /// 값이 객체인 딕셔너리를 읽되, 디코딩되지 않는 항목은 버린다.
    func lenientMap<T: Decodable>(_ type: T.Type, _ key: Key) -> [String: T]? {
        lenient([String: Lossy<T>].self, key)?.compactMapValues { $0.value }
    }
}

struct CacheWindow: Decodable {
    let used: Double?
    let resetsAt: Double?
    let stale: Bool?

    private enum CodingKeys: String, CodingKey { case used, resetsAt, stale }

    init(from decoder: Decoder) throws {
        // 객체가 아니면(null, 숫자…) 여기서 실패 → Lossy 가 이 창만 건너뛴다.
        let c = try decoder.container(keyedBy: CodingKeys.self)
        used = c.lenient(Double.self, .used)
        resetsAt = c.lenient(Double.self, .resetsAt)
        stale = c.lenient(Bool.self, .stale)
    }
}

struct CacheProvider: Decodable {
    let windows: [String: CacheWindow]?
    let plan: String?
    let group: String?

    private enum CodingKeys: String, CodingKey { case windows, plan, group }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        windows = c.lenientMap(CacheWindow.self, .windows)
        plan = c.lenient(String.self, .plan)
        group = c.lenient(String.self, .group)
    }
}

struct CacheFile: Decodable {
    let checkedAt: Double?
    let fetchedAt: Double?
    let error: String?
    let errorCode: String?
    let notInstalled: Bool?
    // Claude 자동 조회 차단(claude.json, 없으면 claude-gate.json)
    let backoffUntil: Double?
    let unsupportedCli: Bool?
    let unsupportedCliSig: String?
    let unsupportedCliSigs: [String]?
    let cliSig: String?
    /// `"cliSig": null` — 마지막 확인 때 실행할 CLI 가 없었다(필드가 없는 것과 다르다).
    let cliSigNull: Bool
    let providers: [String: CacheProvider]?

    private enum CodingKeys: String, CodingKey {
        case checkedAt, fetchedAt, error, errorCode, notInstalled, backoffUntil, unsupportedCli, unsupportedCliSig, unsupportedCliSigs, cliSig, providers
    }

    init(from decoder: Decoder) throws {
        // 최상위가 객체가 아니면 실패(= 파일을 읽을 수 없음)로 둔다.
        let c = try decoder.container(keyedBy: CodingKeys.self)
        checkedAt = c.lenient(Double.self, .checkedAt)
        fetchedAt = c.lenient(Double.self, .fetchedAt)
        error = c.lenient(String.self, .error)
        errorCode = c.lenient(String.self, .errorCode)
        notInstalled = c.lenient(Bool.self, .notInstalled)
        backoffUntil = c.lenient(Double.self, .backoffUntil)
        unsupportedCli = c.lenient(Bool.self, .unsupportedCli)
        unsupportedCliSig = c.lenient(String.self, .unsupportedCliSig)
        unsupportedCliSigs = c.lenient([String].self, .unsupportedCliSigs)
        cliSig = c.lenient(String.self, .cliSig)
        cliSigNull = c.contains(.cliSig) && (try? c.decodeNil(forKey: .cliSig)) == true
        providers = c.lenientMap(CacheProvider.self, .providers)
    }
}

/// Claude CLI 자동 조회를 막는 상태. lib/providers.js 의 withClaudeGate · loadAll().blocked 와 같은 기준.
struct ClaudeGate {
    /// 토큰을 쓰는 구버전 CLI 라서 막혔는지. CLI 가 바뀌었는지는 헬퍼가 실행 파일 식별값으로 판단한다.
    let blocked: Bool
    let unsupportedCli: Bool
    let backoffUntil: Double

    init(cache: CacheFile?, gate: CacheFile?, nowMs: Double) {
        let until = cache?.backoffUntil ?? gate?.backoffUntil ?? 0
        let sigs = [cache, gate]
            .flatMap { [$0?.unsupportedCliSig].compactMap { $0 } + ($0?.unsupportedCliSigs ?? []) }
            .filter { !$0.isEmpty }
        let cliSig = cache?.cliSig ?? ""
        // 시계가 뒤로 돌아가 너무 먼 미래가 된 값은 무시한다(최대 6시간 + 여유 5분).
        backoffUntil = until - nowMs <= (6 * 60 + 5) * 60_000 ? until : 0
        unsupportedCli = (cache?.unsupportedCli ?? gate?.unsupportedCli) == true
        let noCli = cache?.notInstalled == true || cache?.cliSigNull == true
        // 버전('@x.y.z') 없이 기록된 cliSig 는 같은 파일의 차단 기록과 일치한다(sigListed).
        let listed = sigs.contains { $0 == cliSig || (!cliSig.contains("@") && $0.hasPrefix(cliSig + "@")) }
        blocked = unsupportedCli && !noCli && (sigs.isEmpty ? until > nowMs : cliSig.isEmpty || listed)
    }
}

/// lib/providers.js 의 MIN_VALID_TS(2000-01-01). 이보다 이른 시각(0 포함)은 "리셋 시각 없음".
let MIN_VALID_TS: Double = 946_684_800_000

struct WindowMetric: Identifiable {
    let id: String
    let name: String
    /// nil = 알 수 없음(리셋 시각이 지나 새 값을 기다리는 중 등). 0% 로 꾸며 내지 않는다.
    let used: Double?
    let resetsAt: Double?
    let stale: Bool
}

struct ProviderMetric: Identifiable {
    let id: String
    let name: String
    let shortName: String
    let source: String
    let badge: String?
    let accent: Color
    let windows: [WindowMetric]
    let fetchedAt: Double?
    let error: String?
    let errorCode: String?
    let notInstalled: Bool
    /// Claude 전용: 구버전 CLI 라서 자동 조회가 막혀 있음.
    let blocked: Bool
}

// MARK: - Customization Models

struct RingSlotConfig: Codable, Equatable, Identifiable {
    var id: Int
    var provider: String // claude | codex | gemini | agy3p | none
    var window: String   // 5h | weekly
    var colorHex: String

    static let defaults: [RingSlotConfig] = [
        RingSlotConfig(id: 0, provider: "claude", window: "weekly", colorHex: "#f59e0b"),
        RingSlotConfig(id: 1, provider: "codex", window: "5h", colorHex: "#10b981"),
        RingSlotConfig(id: 2, provider: "gemini", window: "5h", colorHex: "#a78bfa"),
    ]
}

enum CompactStyle: String, CaseIterable {
    case orb = "orb"
    case pillBar = "bar"

    func label(_ t: L10n) -> String {
        switch self {
        case .orb: return t(.styleOrb)
        case .pillBar: return t(.styleBar)
        }
    }
}

enum OrbSize: String, CaseIterable {
    case small = "S"
    case medium = "M"
    case large = "L"

    var orbDimension: CGFloat {
        switch self {
        case .small: return 62
        case .medium: return 82
        case .large: return 108
        }
    }

    var ringSize: CGFloat {
        switch self {
        case .small: return 48
        case .medium: return 64
        case .large: return 86
        }
    }

    var cornerRadius: CGFloat {
        switch self {
        case .small: return 18
        case .medium: return 24
        case .large: return 30
        }
    }

    // 미니 바 치수. 창 폭 계산(barWidth)과 화면(compactMiniBar)이 같은 값을 쓴다.
    var barHeight: CGFloat {
        switch self {
        case .small: return 36
        case .medium: return 42
        case .large: return 48
        }
    }

    var barRing: CGFloat {
        switch self {
        case .small: return 13
        case .medium: return 15
        case .large: return 17
        }
    }

    var barPctFont: CGFloat {
        switch self {
        case .small: return 10.5
        case .medium: return 12
        case .large: return 13
        }
    }

    var barNameFont: CGFloat { barPctFont - 1 }

    static let barItemGap: CGFloat = 10
    static let barInnerGap: CGFloat = 4
    static let barPadding: CGFloat = 12

    /// 모든 슬롯이 "100%" 여도 잘리지 않는 미니 바 창 폭.
    private func barWidth(_ slots: [RingSlotConfig]) -> CGFloat {
        let nameFont = NSFont.systemFont(ofSize: barNameFont, weight: .medium)
        let base = NSFont.systemFont(ofSize: barPctFont, weight: .bold)
        let pctFont = base.fontDescriptor.withDesign(.rounded).flatMap { NSFont(descriptor: $0, size: barPctFont) } ?? base
        func width(_ s: String, _ font: NSFont) -> CGFloat {
            ceil((s as NSString).size(withAttributes: [.font: font]).width)
        }
        let pctWidth = width("100%", pctFont)
        let content = slots.reduce(CGFloat(0)) { sum, slot in
            sum + barRing + Self.barInnerGap + width(UsageFmt.shortProvider(slot.provider), nameFont) + Self.barInnerGap + pctWidth
        }
        let gaps = Self.barItemGap * CGFloat(max(0, slots.count - 1))
        // 안쪽 여백 + 창 여백(8 × 2) + 글꼴 반올림 여유
        let measured = content + gaps + Self.barPadding * 2 + 16 + 4
        let perSlot: CGFloat = self == .small ? 76 : self == .medium ? 88 : 100
        return max(CGFloat(max(1, slots.count)) * perSlot + 32, measured)
    }

    func windowSize(for style: CompactStyle, slots: [RingSlotConfig]) -> NSSize {
        switch style {
        case .orb:
            let d = orbDimension + 16
            return NSSize(width: d, height: d)
        case .pillBar:
            return NSSize(width: barWidth(slots), height: barHeight + 16)
        }
    }
}

enum DesktopTab: String {
    case details
    case customize
}

// MARK: - Color Hex Helper

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&int)
        let r, g, b: Double
        if cleaned.count == 6 {
            r = Double((int >> 16) & 0xff) / 255.0
            g = Double((int >> 8) & 0xff) / 255.0
            b = Double(int & 0xff) / 255.0
        } else {
            r = 0.31; g = 0.61; b = 0.98
        }
        self.init(red: r, green: g, blue: b)
    }
}

let SWATCH_HEXES = ["#f59e0b", "#10b981", "#a78bfa", "#38bdf8", "#4f9cf9", "#f472b6", "#ef4444"]

// MARK: - Formatting Helpers

enum UsageFmt {
    static func rel(_ ms: Double, _ t: L10n) -> String {
        if ms <= 0 { return "0\(t(.unitM))" }
        let mins = Int(ms / 60000.0)
        let d = mins / 1440
        let h = (mins % 1440) / 60
        let m = mins % 60
        if d >= 1 { return "\(d)\(t(.unitD)) \(h)\(t(.unitH))" }
        if h >= 1 { return "\(h)\(t(.unitH)) \(m)\(t(.unitM))" }
        return "\(m)\(t(.unitM))"
    }

    static func ago(_ ms: Double, _ t: L10n) -> String {
        if ms < 60000 { return t(.justNow) }
        return t(.ago, rel(ms, t))
    }

    static func at(_ tsMs: Double, now: Date) -> String {
        let d = Date(timeIntervalSince1970: tsMs / 1000.0)
        let cal = Calendar.current
        let fmt = DateFormatter()
        fmt.dateFormat = cal.isDate(d, inSameDayAs: now) ? "HH:mm" : "M/d HH:mm"
        return fmt.string(from: d)
    }

    static func shortProvider(_ id: String) -> String {
        switch id {
        case "claude": return "Claude"
        case "codex": return "GPT"
        case "gemini": return "Gemini"
        case "agy3p": return "3P"
        default: return id
        }
    }

    /// 링/메뉴에 붙는 짧은 구간 표시.
    static func windowTag(_ name: String) -> String {
        switch name {
        case "weekly": return "W"
        case "daily": return "D"
        default: return name
        }
    }
}

// MARK: - Child Process Runner (no pipe deadlock, hard deadline)

struct ProcResult {
    let status: Int32
    let stdout: Data
    let timedOut: Bool
    let launchError: String?

    var ok: Bool { launchError == nil && !timedOut && status == 0 }
}

/// 자식 프로세스를 실행하고 기다린다. 메인 스레드에서 부르지 말 것(블로킹).
/// - 쓰지 않는 stdout/stderr 는 /dev/null 로 보내 파이프가 차서 멈추는 일이 없게 한다.
/// - stdout 이 필요하면 별도 스레드가 동시에 읽고(maxBytes 까지만 보관) 나머지는 버린다.
/// - deadline 이 지나면 SIGTERM, 그래도 살아 있으면 SIGKILL.
enum ProcRunner {
    private final class Collector {
        private let lock = NSLock()
        private var data = Data()
        let maxBytes: Int
        init(maxBytes: Int) { self.maxBytes = maxBytes }
        func append(_ bytes: UnsafeRawBufferPointer) {
            lock.lock(); defer { lock.unlock() }
            let room = maxBytes - data.count
            if room > 0 { data.append(contentsOf: bytes.prefix(room)) }
        }
        var value: Data { lock.lock(); defer { lock.unlock() }; return data }
    }

    static func run(
        _ executable: String,
        _ args: [String],
        env: [String: String]? = nil,
        timeout: TimeInterval,
        captureStdout: Bool = false,
        maxBytes: Int = 256 * 1024
    ) -> ProcResult {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: executable)
        proc.arguments = args
        if let env { proc.environment = env }
        proc.standardInput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        let pipe: Pipe? = captureStdout ? Pipe() : nil
        proc.standardOutput = pipe ?? FileHandle.nullDevice

        let exited = DispatchSemaphore(value: 0)
        proc.terminationHandler = { _ in exited.signal() }

        do {
            try proc.run()
        } catch {
            // run() 이 실패했으면 waitUntilExit()/종료 대기를 절대 하지 않는다.
            return ProcResult(status: -1, stdout: Data(), timedOut: false, launchError: error.localizedDescription)
        }

        let collector = Collector(maxBytes: maxBytes)
        let readerDone = DispatchSemaphore(value: 0)
        if let pipe {
            // 부모 쪽 쓰기 끝을 닫아야 자식이 끝날 때 EOF 를 받는다(이미 닫혔으면 아무 일도 없음).
            try? pipe.fileHandleForWriting.close()
            let fd = pipe.fileHandleForReading.fileDescriptor
            DispatchQueue.global(qos: .utility).async {
                var buf = [UInt8](repeating: 0, count: 16 * 1024)
                while true {
                    let n = buf.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
                    if n > 0 {
                        buf.withUnsafeBytes { collector.append(UnsafeRawBufferPointer(rebasing: $0.prefix(n))) }
                    } else if n < 0 && errno == EINTR {
                        continue
                    } else {
                        break
                    }
                }
                withExtendedLifetime(pipe) {}
                readerDone.signal()
            }
        } else {
            readerDone.signal()
        }

        var timedOut = false
        if exited.wait(timeout: .now() + timeout) == .timedOut {
            timedOut = true
            proc.terminate()
            if exited.wait(timeout: .now() + 2) == .timedOut {
                kill(proc.processIdentifier, SIGKILL)
                _ = exited.wait(timeout: .now() + 2)
            }
        }
        // 손자 프로세스가 파이프를 물고 있어도 오래 기다리지 않는다.
        _ = readerDone.wait(timeout: .now() + 1)

        let status: Int32 = proc.isRunning ? -1 : proc.terminationStatus
        return ProcResult(status: status, stdout: collector.value, timedOut: timedOut, launchError: nil)
    }
}

// MARK: - Node.js Discovery

/// Finder 에서 실행한 앱은 셸 PATH 를 물려받지 않으므로 Node 를 직접 찾는다.
enum NodeLocator {
    private static let lock = NSLock()
    private static var cached: String?

    static var home: String { FileManager.default.homeDirectoryForCurrentUser.path }

    static func reset() {
        lock.lock(); cached = nil; lock.unlock()
    }

    /// 블로킹(로그인 셸 조회 최대 2초). 메인 스레드에서 부르지 말 것.
    static func find() -> String? {
        lock.lock()
        let prev = cached
        lock.unlock()
        if let prev, FileManager.default.isExecutableFile(atPath: prev) { return prev }

        let found = staticCandidates().first(where: { FileManager.default.isExecutableFile(atPath: $0) })
            ?? loginShellNode()
        lock.lock(); cached = found; lock.unlock()
        return found
    }

    static func staticCandidates() -> [String] {
        var c = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            "\(home)/.volta/bin/node",
        ]
        c += versioned(root: "\(home)/.nvm/versions/node", suffix: "bin/node")
        c.append("\(home)/.fnm/current/bin/node")
        c += versioned(root: "\(home)/.local/share/fnm/node-versions", suffix: "installation/bin/node")
        c += versioned(root: "\(home)/Library/Application Support/fnm/node-versions", suffix: "installation/bin/node")
        c += [
            "\(home)/.asdf/shims/node",
            "\(home)/.local/share/mise/shims/node",
        ]
        return c
    }

    /// root/<버전>/suffix 들을 높은 semver 순으로.
    static func versioned(root: String, suffix: String) -> [String] {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: root) else { return [] }
        return names
            .compactMap { name -> (v: [Int], path: String)? in
                guard let v = parseSemver(name) else { return nil }
                return (v, "\(root)/\(name)/\(suffix)")
            }
            .sorted { $1.v.lexicographicallyPrecedes($0.v) } // 높은 버전 먼저
            .map(\.path)
    }

    static func parseSemver(_ s: String) -> [Int]? {
        let core = s.hasPrefix("v") ? String(s.dropFirst()) : s
        let parts = core.split(separator: "-", maxSplits: 1).first.map { $0.split(separator: ".") } ?? []
        guard !parts.isEmpty else { return nil }
        var out: [Int] = []
        for p in parts.prefix(3) {
            guard let n = Int(p) else { return nil }
            out.append(n)
        }
        while out.count < 3 { out.append(0) }
        return out
    }

    private static func loginShellNode() -> String? {
        guard FileManager.default.isExecutableFile(atPath: "/bin/zsh") else { return nil }
        let r = ProcRunner.run("/bin/zsh", ["-lc", "command -v node"], timeout: 2, captureStdout: true, maxBytes: 16 * 1024)
        guard r.ok, let out = String(data: r.stdout, encoding: .utf8) else { return nil }
        return out
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .last(where: { $0.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: $0) })
    }

    /// `#!/usr/bin/env node` CLI(codex, claude, gemini …)가 Finder 실행에서도 돌도록 PATH 를 넓힌다.
    static func environment(nodePath: String?) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        var dirs: [String] = []
        if let nodePath { dirs.append((nodePath as NSString).deletingLastPathComponent) }
        dirs += [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "\(home)/.local/bin",
            "\(home)/.volta/bin",
            "\(home)/.npm-global/bin",
        ]
        dirs += (env["PATH"] ?? "").split(separator: ":").map(String.init)
        dirs += ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var seen = Set<String>()
        env["PATH"] = dirs.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
        return env
    }
}

/// 앱 번들 안의 헬퍼(desktop/build.sh 가 Contents/Resources/helper 에 복사). 개발용 경로로 대체하지 않는다.
enum Helper {
    static var root: URL? {
        guard let res = Bundle.main.resourceURL else { return nil }
        let dir = res.appendingPathComponent("helper", isDirectory: true)
        return FileManager.default.fileExists(atPath: dir.path) ? dir : nil
    }

    static func path(_ rel: String) -> String? {
        guard let root else { return nil }
        let p = root.appendingPathComponent(rel).path
        return FileManager.default.fileExists(atPath: p) ? p : nil
    }
}

enum RefreshIssue: Equatable {
    case nodeMissing
    case helperMissing
    case timedOut
    case launchFailed(String)
    /// 헬퍼가 0 이 아닌 코드로 끝남.
    case helperFailed(Int32)
}

// MARK: - Claude Code Hook (bundled lib/claude-setup.js)

enum ClaudeHook {
    static let statusJS = """
    const s = require(process.env.QR_SETUP_JS);
    const r = s.getClaudeHookStatus();
    process.stdout.write(JSON.stringify({ status: r.status, command: r.command || null, settingsFile: r.settingsFile }));
    """

    static let installJS = """
    const s = require(process.env.QR_SETUP_JS);
    const r = s.installClaudeHook(process.env.QR_HELPER_ROOT, {
      nodeBin: process.env.QR_NODE_BIN,
      overwrite: process.env.QR_OVERWRITE === '1',
      expectedCommand: process.env.QR_OVERWRITE === '1' ? process.env.QR_EXPECTED_COMMAND : undefined,
    });
    process.stdout.write(JSON.stringify(r));
    """

    /// 블로킹. 결과 JSON 객체 또는 nil.
    static func run(_ script: String, node: String, extraEnv: [String: String], timeout: TimeInterval = 10) -> (json: [String: Any]?, timedOut: Bool) {
        var env = NodeLocator.environment(nodePath: node)
        for (k, v) in extraEnv { env[k] = v }
        let r = ProcRunner.run(node, ["-e", script], env: env, timeout: timeout, captureStdout: true)
        guard r.ok else { return (nil, r.timedOut) }
        let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any]
        return (obj, false)
    }
}

// MARK: - Store (File Watcher + Polling + Custom Settings)

@MainActor
final class UsageStore: ObservableObject {
    @Published var providers: [ProviderMetric] = []
    @Published var slots: [RingSlotConfig] = UsageStore.loadSlots() {
        didSet {
            UsageStore.saveSlots(slots)
            onCompactLayoutChanged?()
            onStateChanged?()
        }
    }
    @Published var barModeLeft: Bool = UserDefaults.standard.object(forKey: "qr.barModeLeft") as? Bool ?? true {
        didSet { UserDefaults.standard.set(barModeLeft, forKey: "qr.barModeLeft"); onStateChanged?() }
    }
    @Published var compactStyle: CompactStyle = CompactStyle(rawValue: UserDefaults.standard.string(forKey: "qr.compactStyle") ?? "orb") ?? .orb {
        didSet { UserDefaults.standard.set(compactStyle.rawValue, forKey: "qr.compactStyle"); onCompactLayoutChanged?() }
    }
    @Published var orbSize: OrbSize = OrbSize(rawValue: UserDefaults.standard.string(forKey: "qr.orbSize") ?? "M") ?? .medium {
        didSet { UserDefaults.standard.set(orbSize.rawValue, forKey: "qr.orbSize"); onCompactLayoutChanged?() }
    }
    @Published var widgetOpacity: Double = {
        let v = UserDefaults.standard.double(forKey: "qr.opacity")
        return v >= 0.4 && v <= 1.0 ? v : 0.96
    }() {
        didSet { UserDefaults.standard.set(widgetOpacity, forKey: "qr.opacity") }
    }
    /// 불변식: 5 <= warnAt < dangerAt <= 100
    @Published var warnAt: Int = UsageStore.initialThresholds().warn {
        didSet {
            if warnAt >= dangerAt { warnAt = max(5, dangerAt - 5) }
            if warnAt < 5 { warnAt = 5 }
            UserDefaults.standard.set(warnAt, forKey: "qr.warnAt")
        }
    }
    @Published var dangerAt: Int = UsageStore.initialThresholds().danger {
        didSet {
            if dangerAt <= warnAt { dangerAt = min(100, warnAt + 5) }
            if dangerAt > 100 { dangerAt = 100 }
            UserDefaults.standard.set(dangerAt, forKey: "qr.dangerAt")
        }
    }
    @Published var refreshSeconds: Int = {
        let v = UserDefaults.standard.integer(forKey: "qr.refreshSeconds")
        return v >= 15 ? v : 60
    }() {
        didSet { UserDefaults.standard.set(refreshSeconds, forKey: "qr.refreshSeconds"); restartRefreshTimer() }
    }
    /// Claude 사용량을 공식 claude CLI 로 5분마다 조회할지. 끄면 statusLine 훅으로만 갱신된다.
    @Published var claudeCliPoll: Bool = UserDefaults.standard.object(forKey: "qr.claudeCliPoll") as? Bool ?? true {
        didSet {
            guard oldValue != claudeCliPoll else { return }
            UserDefaults.standard.set(claudeCliPoll, forKey: "qr.claudeCliPoll")
            restartRefreshTimer()
            if claudeCliPoll {
                lastClaudeAttempt = .distantPast
                refreshNow(force: false)
            }
        }
    }
    @Published var alwaysOnTop: Bool = UserDefaults.standard.object(forKey: "qr.alwaysOnTop") as? Bool ?? true {
        didSet { UserDefaults.standard.set(alwaysOnTop, forKey: "qr.alwaysOnTop"); onAlwaysOnTopChanged?(alwaysOnTop) }
    }
    @Published var isPinned: Bool = UserDefaults.standard.object(forKey: "qr.isPinned") as? Bool ?? false {
        didSet { UserDefaults.standard.set(isPinned, forKey: "qr.isPinned") }
    }
    @Published var language: AppLanguage = AppLanguage(rawValue: UserDefaults.standard.string(forKey: "qr.language") ?? "auto") ?? .auto {
        didSet { UserDefaults.standard.set(language.rawValue, forKey: "qr.language"); onStateChanged?() }
    }
    @Published var activeTab: DesktopTab = .details
    @Published var isExpanded: Bool = false
    @Published var isRefreshing: Bool = false
    @Published var isHovered: Bool = false
    @Published var now: Date = Date()

    // 새로고침/Node 상태
    @Published var refreshIssue: RefreshIssue? {
        didSet { if oldValue != refreshIssue { onStateChanged?() } }
    }
    var nodeMissing: Bool { refreshIssue == .nodeMissing }

    // Claude Code 훅 상태 (lib/claude-setup.js getClaudeHookStatus().status, 또는 "no_node" / "helper_missing" / "error")
    @Published var hookStatus: String?
    @Published var hookCommand: String?
    /// 헬퍼가 알려 준 settings.json 경로(CLAUDE_CONFIG_DIR 반영).
    @Published var hookSettingsFile = "~/.claude/settings.json"
    @Published var hookBusy = false
    @Published var hookMessage: String?
    @Published var hookMessageIsError = false

    var t: L10n { L10n.resolve(language) }

    var onToggleExpand: ((Bool) -> Void)?
    var onCompactLayoutChanged: (() -> Void)?
    var onAlwaysOnTopChanged: ((Bool) -> Void)?
    var onStateChanged: (() -> Void)?

    /// lib/providers.js 의 cacheDir() 와 같은 규칙(빈 값은 없는 것으로 본다).
    private let cacheDir: URL = {
        let env = ProcessInfo.processInfo.environment
        if let dir = env["AI_USAGE_CACHE_DIR"], !dir.isEmpty {
            return URL(fileURLWithPath: dir, isDirectory: true)
        }
        let home = env["AI_USAGE_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.homeDirectoryForCurrentUser
        return home.appendingPathComponent(".cache/ai-usage-bar", isDirectory: true)
    }()
    /// lib/providers.js 의 CLAUDE_REFRESH_MS. 429 를 피하려고 새로고침 간격 설정과 따로 둔다.
    private static let claudeRefreshMs: Double = 5 * 60_000
    /// 마지막으로 Claude 조회 헬퍼를 부른 시각. 헬퍼가 조회를 건너뛰어 checkedAt 이 그대로여도 매번 다시 부르지 않게 한다.
    private var lastClaudeAttempt: Date = .distantPast
    private var dirFD: Int32 = -1
    private var watcher: DispatchSourceFileSystemObject?
    private var tickTimer: Timer?
    private var bgRefreshTimer: Timer?
    private var lastToggleAt: Date = .distantPast

    static func loadSlots() -> [RingSlotConfig] {
        if let data = UserDefaults.standard.data(forKey: "qr.slots"),
           let decoded = try? JSONDecoder().decode([RingSlotConfig].self, from: data),
           decoded.count == 3 {
            return decoded
        }
        return RingSlotConfig.defaults
    }

    static func saveSlots(_ slots: [RingSlotConfig]) {
        if let data = try? JSONEncoder().encode(slots) {
            UserDefaults.standard.set(data, forKey: "qr.slots")
        }
    }

    static func initialThresholds() -> (warn: Int, danger: Int) {
        let w = UserDefaults.standard.object(forKey: "qr.warnAt") as? Int ?? 70
        let d = UserDefaults.standard.object(forKey: "qr.dangerAt") as? Int ?? 90
        guard w >= 5, d <= 100, w < d else { return (70, 90) }
        return (w, d)
    }

    init() {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        reloadFromCache()
        startWatching()
        startTimers()
        refreshNow(force: false)
        checkHookStatus()
    }

    func applyPreset(_ id: String) {
        switch id {
        case "default":
            slots = RingSlotConfig.defaults
            compactStyle = .orb
            barModeLeft = true
        case "5h":
            slots = [
                RingSlotConfig(id: 0, provider: "claude", window: "5h", colorHex: "#f59e0b"),
                RingSlotConfig(id: 1, provider: "codex", window: "5h", colorHex: "#10b981"),
                RingSlotConfig(id: 2, provider: "gemini", window: "5h", colorHex: "#a78bfa"),
            ]
            compactStyle = .orb
            barModeLeft = true
        case "minibar":
            slots = RingSlotConfig.defaults
            compactStyle = .pillBar
            barModeLeft = true
        case "claude":
            slots = [
                RingSlotConfig(id: 0, provider: "claude", window: "5h", colorHex: "#4f9cf9"),
                RingSlotConfig(id: 1, provider: "claude", window: "weekly", colorHex: "#f59e0b"),
                RingSlotConfig(id: 2, provider: "none", window: "5h", colorHex: "#a78bfa"),
            ]
            compactStyle = .orb
            barModeLeft = true
        default:
            break
        }
    }

    /// "Reset All": 위젯 설정 전체(orbSize 포함). 창 위치·크기는 메뉴의 "Reset Position & Size" 가 따로 담당.
    func resetDefaults() {
        slots = RingSlotConfig.defaults
        barModeLeft = true
        compactStyle = .orb
        orbSize = .medium
        widgetOpacity = 0.96
        // 불변식(warn < danger)을 지키는 순서로 설정한다.
        dangerAt = 100
        warnAt = 70
        dangerAt = 90
        refreshSeconds = 60
        claudeCliPoll = true
        alwaysOnTop = true
    }

    private func readCache(_ name: String) -> CacheFile? {
        guard let data = try? Data(contentsOf: cacheDir.appendingPathComponent("\(name).json")) else { return nil }
        return try? JSONDecoder().decode(CacheFile.self, from: data)
    }

    /// 설정이 켜져 있을 뿐 아니라 실제로 Claude CLI 조회가 돌고 있는 상태인지(안내 문구용).
    var claudePollActive: Bool {
        guard claudeCliPoll, !nodeMissing else { return false }
        guard let c = providers.first(where: { $0.id == "claude" }) else { return true }
        return !c.notInstalled && !c.blocked
    }

    func reloadFromCache() {
        let nowDate = Date()
        let nowMs = nowDate.timeIntervalSince1970 * 1000.0
        self.now = nowDate

        let sourceNames = ["claude", "codex", "agy"]
        var parsedFiles: [String: CacheFile] = [:]
        for src in sourceNames { parsedFiles[src] = readCache(src) }
        let claudeGate = ClaudeGate(cache: parsedFiles["claude"], gate: readCache("claude-gate"), nowMs: nowMs)

        let specs: [(id: String, name: String, short: String, src: String, color: Color)] = [
            ("claude", "Claude", "Claude", "claude", Color(hex: "#f59e0b")),
            ("codex", "GPT (Codex)", "GPT", "codex", Color(hex: "#10b981")),
            ("gemini", "Gemini (Antigravity)", "Gemini", "agy", Color(hex: "#a78bfa")),
            ("agy3p", "Antigravity 3P", "3P", "agy", Color(hex: "#38bdf8")),
        ]
        let winOrder = ["5h", "daily", "weekly"]

        var result: [ProviderMetric] = []
        for s in specs {
            let file = parsedFiles[s.src]
            let rawProv = file?.providers?[s.id]
            let rawWins = rawProv?.windows ?? [:]
            let sortedKeys = rawWins.keys.sorted { a, b in
                let ia = winOrder.firstIndex(of: a) ?? 99, ib = winOrder.firstIndex(of: b) ?? 99
                return ia != ib ? ia < ib : a < b
            }
            let wins: [WindowMetric] = sortedKeys.compactMap { key in
                guard let w = rawWins[key] else { return nil }
                return UsageStore.normalizeWindow(name: key, w, nowMs: nowMs)
            }
            result.append(ProviderMetric(
                id: s.id,
                name: s.name,
                shortName: s.short,
                source: s.src,
                badge: rawProv?.plan ?? rawProv?.group,
                accent: s.color,
                windows: wins,
                fetchedAt: file?.fetchedAt.flatMap { $0 > 0 ? $0 : nil },
                error: file?.error.flatMap { $0.isEmpty ? nil : $0 },
                errorCode: file?.errorCode.flatMap { $0.isEmpty ? nil : $0 },
                notInstalled: file?.notInstalled ?? false,
                blocked: s.id == "claude" && claudeGate.blocked
            ))
        }

        self.providers = result
        onStateChanged?()
    }

    /// lib/providers.js normalizeWindow 와 같은 규칙:
    ///  - resetsAt <= 0(또는 MIN_VALID_TS 이전) 은 nil
    ///  - 리셋 시각이 지났거나 stale 표시가 있으면 used = nil, stale = true (0% 사용 / 100% 남음으로 꾸미지 않음)
    ///  - 그 밖에 used 가 없으면 창을 버린다
    static func normalizeWindow(name: String, _ w: CacheWindow, nowMs: Double) -> WindowMetric? {
        let resets: Double? = w.resetsAt.flatMap { $0.isFinite && $0 > MIN_VALID_TS ? $0 : nil }
        var used: Double? = w.used.flatMap { $0.isFinite ? max(0, min(100, $0)) : nil }
        var stale = w.stale ?? false
        if let r = resets, r <= nowMs { stale = true }
        if stale { used = nil }
        if used == nil && !stale { return nil }
        return WindowMetric(id: name, name: name, used: used, resetsAt: resets, stale: stale)
    }

    /// 설정한 구간을 우선. 그 구간이 아예 없을 때만 값이 있는 다른 구간으로 대체한다(라벨은 slotTag 가 실제 구간으로 표시).
    func windowForSlot(_ slot: RingSlotConfig) -> WindowMetric? {
        guard slot.provider != "none",
              let p = providers.first(where: { $0.id == slot.provider }) else { return nil }
        if let exact = p.windows.first(where: { $0.name == slot.window }) { return exact }
        return p.windows.first(where: { $0.used != nil })
    }

    func isFallback(_ slot: RingSlotConfig, _ win: WindowMetric?) -> Bool {
        guard let win else { return false }
        return win.name != slot.window
    }

    /// 실제로 보여 주는 구간의 짧은 표시. 대체 구간이면 "*" 를 붙인다(예: "W*").
    func slotTag(_ slot: RingSlotConfig, _ win: WindowMetric?) -> String {
        guard let win, isFallback(slot, win) else { return UsageFmt.windowTag(slot.window) }
        return UsageFmt.windowTag(win.name) + "*"
    }

    func slotHelp(_ slot: RingSlotConfig, _ win: WindowMetric?) -> String {
        guard let win, isFallback(slot, win) else { return "" }
        return t(.fallbackHelp, t.windowLabel(slot.window), t.windowLabel(win.name))
    }

    /// nil = 표시할 값 없음("–").
    func displayPct(for win: WindowMetric?) -> Double? {
        guard let u = win?.used else { return nil }
        return barModeLeft ? max(0, min(100, 100 - u)) : max(0, min(100, u))
    }

    func pctText(_ win: WindowMetric?) -> String {
        guard let p = displayPct(for: win) else { return "–" }
        return "\(Int(round(p)))%"
    }

    func alertColor(for win: WindowMetric?, fallback: Color) -> Color {
        guard let u = win?.used else { return fallback }
        if u >= Double(dangerAt) { return Color(hex: "#ef4444") }
        if u >= Double(warnAt) { return Color(hex: "#f59e0b") }
        return fallback
    }

    var activeSlots: [RingSlotConfig] {
        slots.filter { $0.provider != "none" }
    }

    func setExpanded(_ expanded: Bool, force: Bool = false) {
        guard isExpanded != expanded else { return }
        let now = Date()
        if !force && now.timeIntervalSince(lastToggleAt) < 0.2 { return }
        lastToggleAt = now
        isHovered = false
        isExpanded = expanded
        onToggleExpand?(expanded)
        if expanded { checkHookStatus() }
    }

    func toggleExpanded() {
        setExpanded(!isExpanded)
    }

    // MARK: Refresh

    /// 자동 새로고침에서 지금 조회할 도구별 헬퍼 인자. 주기가 지난 도구만 고른다.
    private func staleJobs() -> [[String]] {
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        func isDue(_ file: CacheFile?, _ gapMs: Double) -> Bool {
            guard let checked = file?.checkedAt, checked <= nowMs else { return true }
            return nowMs - checked >= gapMs
        }
        var jobs: [[String]] = []
        let gapMs = Double(max(15, refreshSeconds - 10)) * 1000.0
        let due = ["codex", "agy"].filter { isDue(readCache($0), gapMs) }
        // 간격은 여기서 이미 확인했으므로 --auto(헬퍼의 60초 고정 간격)를 붙이지 않는다.
        if !due.isEmpty { jobs.append(["--source", due.joined(separator: ",")]) }

        if claudeCliPoll, Date().timeIntervalSince(lastClaudeAttempt) * 1000.0 >= Self.claudeRefreshMs {
            let file = readCache("claude")
            let gate = ClaudeGate(cache: file, gate: readCache("claude-gate"), nowMs: nowMs)
            // 구버전 CLI 차단은 CLI 가 업데이트됐는지 헬퍼가 확인해야 하므로 그대로 부른다(--auto 라 막힌 CLI 는 실행하지 않음).
            let resting = !gate.blocked && gate.backoffUntil > nowMs
            if isDue(file, Self.claudeRefreshMs) && !resting {
                lastClaudeAttempt = Date()
                jobs.append(["--source", "claude", "--auto"])
            }
        }
        return jobs
    }

    /// force: 사용자가 누른 새로고침. 헬퍼를 인자 없이 불러 codex/agy 를 바로 조회하고, Claude 는 헬퍼가 5분 간격과 429 대기를 지킨다.
    func refreshNow(force: Bool) {
        guard !isRefreshing else { return }
        guard let scriptPath = Helper.path("bin/ai-usage.js") else {
            refreshIssue = .helperMissing
            reloadFromCache()
            return
        }

        var jobs: [[String]] = [[]]
        if !force {
            jobs = staleJobs()
            if jobs.isEmpty {
                if refreshIssue == nil { return }
                // 조회할 것은 없지만 지난 문제(Node 없음 등)가 풀렸는지 조회 없이 확인한다.
                jobs = [["--cached"]]
            }
        }
        let pollEnv = claudeCliPoll ? "1" : "0"
        let cachedOnly = jobs == [["--cached"]]

        isRefreshing = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var issue: RefreshIssue?
            // 어떤 경로로 끝나든 isRefreshing 을 반드시 내린다.
            defer {
                let finalIssue = issue
                Task { @MainActor in
                    guard let self else { return }
                    self.isRefreshing = false
                    // --cached 는 조회를 하지 않으므로 성공해도 직전 조회의 실패(helperFailed·timedOut)는 풀리지 않는다.
                    var keep = false
                    if cachedOnly, finalIssue == nil {
                        switch self.refreshIssue {
                        case .helperFailed?, .timedOut?: keep = true
                        default: break
                        }
                    }
                    if !keep { self.refreshIssue = finalIssue }
                    self.reloadFromCache()
                }
            }
            guard let node = NodeLocator.find() else {
                issue = .nodeMissing
                return
            }
            var env = NodeLocator.environment(nodePath: node)
            env["AI_USAGE_CLAUDE_CLI_POLL"] = pollEnv
            for args in jobs {
                let r = ProcRunner.run(node, [scriptPath] + args, env: env, timeout: 45)
                if let err = r.launchError {
                    issue = .launchFailed(err)
                    return
                }
                // 한 도구가 실패해도 다음 도구는 조회하고, 처음 문제를 알린다.
                if r.timedOut {
                    issue = issue ?? .timedOut
                } else if r.status != 0 {
                    issue = issue ?? .helperFailed(r.status)
                }
            }
        }
    }

    /// Node 를 새로 설치한 뒤 "다시 찾기".
    func retryNodeDiscovery() {
        NodeLocator.reset()
        refreshNow(force: true)
        checkHookStatus()
    }

    // MARK: Claude Code hook

    func checkHookStatus() {
        guard !hookBusy else { return }
        guard let setupJS = Helper.path("lib/claude-setup.js") else {
            hookStatus = "helper_missing"
            return
        }
        hookBusy = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var status = "error"
            var command: String?
            var settingsFile: String?
            defer {
                let s = status, c = command, f = settingsFile
                Task { @MainActor in
                    guard let self else { return }
                    self.hookBusy = false
                    if let f { self.hookSettingsFile = f }
                    self.hookStatus = s
                    self.hookCommand = c
                    if s == "no_node" { self.refreshIssue = .nodeMissing }
                }
            }
            guard let node = NodeLocator.find() else {
                status = "no_node"
                return
            }
            let r = ClaudeHook.run(ClaudeHook.statusJS, node: node, extraEnv: ["QR_SETUP_JS": setupJS])
            if let json = r.json, let s = json["status"] as? String {
                status = s
                command = json["command"] as? String
                settingsFile = json["settingsFile"] as? String
            }
        }
    }

    /// Claude 카드의 연결/업데이트 버튼. 다른 statusLine 이 있으면 확인 대화 상자를 띄운다.
    func connectClaudeHookTapped() {
        guard !hookBusy else { return }
        if hookStatus == "other", let command = hookCommand {
            confirmReplaceHook(command)
        } else {
            // 다른 statusLine 이 있으면 has_other 와 그 명령이 돌아오고, 그때 확인을 받는다.
            installHook(approvedCommand: nil)
        }
    }

    /// 대화 상자에 보여 준 바로 그 명령만 승인한 것으로 넘긴다. 상자가 떠 있는 동안 hookCommand 가 바뀌어도 영향이 없다.
    private func confirmReplaceHook(_ command: String) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = t(.hookConfirmTitle)
        alert.informativeText = t(.hookConfirmBody, hookSettingsFile, command)
        alert.addButton(withTitle: t(.hookConfirmReplace))
        alert.addButton(withTitle: t(.cancel))
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn, !hookBusy else { return }
        installHook(approvedCommand: command)
    }

    /// approvedCommand: 사용자가 교체를 승인한 기존 명령. nil 이면 다른 statusLine 을 덮어쓰지 않는다.
    private func installHook(approvedCommand: String?) {
        guard let root = Helper.root, let setupJS = Helper.path("lib/claude-setup.js") else {
            hookStatus = "helper_missing"
            return
        }
        hookBusy = true
        hookMessage = nil
        let t = self.t
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var message: String?
            var isError = true
            var nodeMissing = false
            var otherCommand: String?
            var settingsFile: String?
            defer {
                let m = message, e = isError, nm = nodeMissing, other = otherCommand, f = settingsFile
                Task { @MainActor in
                    guard let self else { return }
                    self.hookBusy = false
                    if let f { self.hookSettingsFile = f }
                    self.hookMessage = m
                    self.hookMessageIsError = e
                    if let other {
                        // 승인받지 않은 명령이 들어 있다(승인 뒤 바뀐 경우 포함). 새 명령을 보여 주고 다시 묻는다.
                        self.hookStatus = "other"
                        self.hookCommand = other
                        self.confirmReplaceHook(other)
                    } else if nm {
                        self.hookStatus = "no_node"
                        self.refreshIssue = .nodeMissing
                    } else {
                        self.checkHookStatus()
                    }
                }
            }
            guard let node = NodeLocator.find() else {
                nodeMissing = true
                return
            }
            let r = ClaudeHook.run(ClaudeHook.installJS, node: node, extraEnv: [
                "QR_SETUP_JS": setupJS,
                "QR_HELPER_ROOT": root.path,
                "QR_NODE_BIN": node,
                "QR_OVERWRITE": approvedCommand != nil ? "1" : "0",
                "QR_EXPECTED_COMMAND": approvedCommand ?? "",
            ])
            guard let json = r.json else {
                message = t(.hookFailed, r.timedOut ? t(.reasonTimeout) : t(.errUnknown))
                return
            }
            if json["ok"] as? Bool == true {
                isError = false
                if let backup = json["backedUp"] as? String, !backup.isEmpty {
                    message = t(.hookInstalledBackup, backup)
                } else {
                    message = t(.hookInstalled)
                }
                return
            }
            if json["reason"] as? String == "has_other", let cmd = json["existingCommand"] as? String, !cmd.isEmpty {
                otherCommand = cmd
                settingsFile = json["settingsFile"] as? String
                return
            }
            let reason: String
            switch json["reason"] as? String {
            case "has_other": reason = t(.reasonHasOther)
            case "invalid_json": reason = t(.reasonInvalidJson)
            case "invalid_shape": reason = t(.reasonInvalidShape)
            case "unsafe_path": reason = t(.reasonUnsafePath)
            case "write_failed": reason = t(.reasonWriteFailed)
            default: reason = (json["message"] as? String) ?? t(.errUnknown)
            }
            message = t(.hookFailed, reason)
        }
    }

    // MARK: Watching & timers

    private func startWatching() {
        dirFD = open(cacheDir.path, O_EVTONLY)
        guard dirFD >= 0 else { return }
        let src = DispatchSource.makeFileSystemObjectSource(fileDescriptor: dirFD, eventMask: .write, queue: .main)
        src.setEventHandler { [weak self] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
                self?.reloadFromCache()
            }
        }
        src.setCancelHandler { [fd = dirFD] in close(fd) }
        src.resume()
        watcher = src
    }

    private func startTimers() {
        tickTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.reloadFromCache() }
        }
        restartRefreshTimer()
    }

    private func restartRefreshTimer() {
        bgRefreshTimer?.invalidate()
        // Claude 의 5분 간격이 긴 새로고침 간격에 밀려 10분이 되지 않도록 1분마다는 확인한다.
        // 주기가 되지 않은 도구는 staleJobs 가 걸러 낸다.
        let interval = TimeInterval(max(15, claudeCliPoll ? min(60, refreshSeconds) : refreshSeconds))
        bgRefreshTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refreshNow(force: false) }
        }
    }

    deinit {
        watcher?.cancel()
        tickTimer?.invalidate()
        bgRefreshTimer?.invalidate()
    }
}

// MARK: - Glass Background

struct VisualEffectGlass: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .hudWindow
    var cornerRadius: CGFloat = 22

    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = .behindWindow
        v.state = .active
        v.wantsLayer = true
        v.layer?.cornerRadius = cornerRadius
        v.layer?.masksToBounds = true
        return v
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.layer?.cornerRadius = cornerRadius
    }
}

// MARK: - Concentric Ring Graphic (Driven by Custom Slots)

struct RingEntry {
    let active: Bool
    let hasData: Bool
    let pct: Double
    let color: Color
}

struct ConcentricRingsView: View {
    let entries: [RingEntry]
    let size: CGFloat
    var showSparkle: Bool = true
    var centerText: String? = nil

    var body: some View {
        let scale = size / 100.0
        let specs: [(r: CGFloat, lw: CGFloat)] = [
            (42 * scale, 7.5 * scale),
            (31 * scale, 7.5 * scale),
            (20 * scale, 7.0 * scale),
        ]

        ZStack {
            ForEach(0..<min(entries.count, 3), id: \.self) { idx in
                if entries[idx].active {
                    ringLayer(
                        radius: specs[idx].r,
                        lineWidth: specs[idx].lw,
                        pct: entries[idx].hasData ? entries[idx].pct : 0,
                        color: entries[idx].color
                    )
                }
            }

            if let text = centerText {
                Text(text)
                    .font(.system(size: max(8.5, 11 * scale), weight: .bold, design: .rounded))
                    .foregroundColor(.white.opacity(0.95))
            } else if showSparkle {
                SparkleShape()
                    .fill(Color.white.opacity(0.88))
                    .frame(width: 14 * scale, height: 14 * scale)
            }
        }
        .frame(width: size, height: size)
    }

    private func ringLayer(radius: CGFloat, lineWidth: CGFloat, pct: Double, color: Color) -> some View {
        let frac = max(0, min(1, pct / 100.0))
        return ZStack {
            Circle()
                .stroke(Color.white.opacity(0.13), lineWidth: lineWidth)
                .frame(width: radius * 2, height: radius * 2)
            if frac > 0.005 {
                Circle()
                    .trim(from: 0, to: frac)
                    .stroke(
                        color,
                        style: StrokeStyle(lineWidth: lineWidth, lineCap: frac >= 0.99 ? .butt : .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .frame(width: radius * 2, height: radius * 2)
                    .animation(.easeOut(duration: 0.35), value: frac)
            }
        }
    }
}

struct MiniDonutRing: View {
    let pct: Double
    let color: Color
    let size: CGFloat

    var body: some View {
        let frac = max(0, min(1, pct / 100.0))
        ZStack {
            Circle().stroke(Color.white.opacity(0.18), lineWidth: 2.2)
            if frac > 0.005 {
                Circle()
                    .trim(from: 0, to: frac)
                    .stroke(color, style: StrokeStyle(lineWidth: 2.2, lineCap: frac >= 0.98 ? .butt : .round))
                    .rotationEffect(.degrees(-90))
            }
        }
        .frame(width: size, height: size)
    }
}

struct SparkleShape: Shape {
    func path(in rect: CGRect) -> Path {
        let cx = rect.midX, cy = rect.midY
        let rx = rect.width / 2, ry = rect.height / 2
        let k: CGFloat = 0.22
        var p = Path()
        p.move(to: CGPoint(x: cx, y: cy - ry))
        p.addQuadCurve(to: CGPoint(x: cx + rx, y: cy), control: CGPoint(x: cx + rx * k, y: cy - ry * k))
        p.addQuadCurve(to: CGPoint(x: cx, y: cy + ry), control: CGPoint(x: cx + rx * k, y: cy + ry * k))
        p.addQuadCurve(to: CGPoint(x: cx - rx, y: cy), control: CGPoint(x: cx - rx * k, y: cy + ry * k))
        p.addQuadCurve(to: CGPoint(x: cx, y: cy - ry), control: CGPoint(x: cx - rx * k, y: cy - ry * k))
        p.closeSubpath()
        return p
    }
}

// MARK: - Window Drag Handle & Explicit Corner Resize Grip

struct WindowDragHandle: NSViewRepresentable {
    var onDoubleClick: () -> Void
    var onDragFinished: () -> Void

    func makeNSView(context: Context) -> HeaderDragNSView {
        let v = HeaderDragNSView()
        v.onDoubleClick = onDoubleClick
        v.onDragFinished = onDragFinished
        return v
    }

    func updateNSView(_ nsView: HeaderDragNSView, context: Context) {
        nsView.onDoubleClick = onDoubleClick
        nsView.onDragFinished = onDragFinished
    }

    final class HeaderDragNSView: NSView {
        var onDoubleClick: (() -> Void)?
        var onDragFinished: (() -> Void)?
        private var startMouse: NSPoint?
        private var startOrigin: NSPoint?
        private var dragged = false

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 {
                onDoubleClick?()
                return
            }
            startMouse = NSEvent.mouseLocation
            startOrigin = window?.frame.origin
            dragged = false
        }

        override func mouseDragged(with event: NSEvent) {
            guard let s = startMouse, let o = startOrigin, let w = window else { return }
            let cur = NSEvent.mouseLocation
            let dx = cur.x - s.x
            let dy = cur.y - s.y
            if hypot(dx, dy) > 3 {
                dragged = true
                w.setFrameOrigin(NSPoint(x: o.x + dx, y: o.y + dy))
            }
        }

        override func mouseUp(with event: NSEvent) {
            if dragged { onDragFinished?() }
            startMouse = nil
            startOrigin = nil
            dragged = false
        }
    }
}

struct WindowResizeGrip: NSViewRepresentable {
    var minSize: NSSize = NSSize(width: 280, height: 320)
    var maxSize: NSSize = NSSize(width: 560, height: 860)
    var onResizeFinished: (NSSize) -> Void

    func makeNSView(context: Context) -> ResizeGripNSView {
        let v = ResizeGripNSView()
        v.minSize = minSize
        v.maxSize = maxSize
        v.onResizeFinished = onResizeFinished
        return v
    }

    func updateNSView(_ nsView: ResizeGripNSView, context: Context) {
        nsView.onResizeFinished = onResizeFinished
    }

    final class ResizeGripNSView: NSView {
        var minSize = NSSize(width: 280, height: 320)
        var maxSize = NSSize(width: 560, height: 860)
        var onResizeFinished: ((NSSize) -> Void)?
        private var startMouse: NSPoint?
        private var startFrame: NSRect?

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func resetCursorRects() {
            addCursorRect(bounds, cursor: .crosshair)
        }

        override func mouseDown(with event: NSEvent) {
            startMouse = NSEvent.mouseLocation
            startFrame = window?.frame
        }

        override func mouseDragged(with event: NSEvent) {
            guard let sm = startMouse, let sf = startFrame, let win = window else { return }
            let cur = NSEvent.mouseLocation
            // 우측 하단 그립: 오른쪽으로 끌면 넓어지고, 아래로 끌면 높아짐 (좌상단 고정)
            let dx = cur.x - sm.x
            let dy = sm.y - cur.y
            let newW = max(minSize.width, min(maxSize.width, sf.width + dx))
            let newH = max(minSize.height, min(maxSize.height, sf.height + dy))
            let newY = sf.maxY - newH
            win.setFrame(NSRect(x: sf.minX, y: newY, width: newW, height: newH), display: true)
        }

        override func mouseUp(with event: NSEvent) {
            if let sz = window?.frame.size { onResizeFinished?(sz) }
            startMouse = nil
            startFrame = nil
        }
    }
}

// MARK: - Main Floating Widget View

struct FloatingWidgetView: View {
    @ObservedObject var store: UsageStore
    var onQuit: () -> Void
    var onHide: () -> Void
    var onHeaderDragged: () -> Void
    var onManualResized: (NSSize) -> Void

    private var t: L10n { store.t }

    private var ringEntries: [RingEntry] {
        store.slots.map { slot in
            let active = slot.provider != "none"
            let win = store.windowForSlot(slot)
            let pct = store.displayPct(for: win)
            let baseColor = Color(hex: slot.colorHex)
            return RingEntry(
                active: active,
                hasData: pct != nil,
                pct: pct ?? 0,
                color: store.alertColor(for: win, fallback: baseColor)
            )
        }
    }

    var body: some View {
        Group {
            if store.isExpanded {
                expandedCard
            } else {
                compactWidget
            }
        }
        .opacity(store.isExpanded ? 1.0 : store.widgetOpacity)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder
    private var compactWidget: some View {
        if store.compactStyle == .pillBar {
            compactMiniBar
        } else {
            compactOrb
        }
    }

    /// Node 가 없거나 새로고침이 실패했을 때 미니 위젯 모서리에 붙는 경고 점.
    @ViewBuilder
    private var issueBadge: some View {
        if store.refreshIssue != nil {
            ZStack {
                Circle().fill(Color(hex: "#f59e0b"))
                Text("!")
                    .font(.system(size: 9, weight: .heavy))
                    .foregroundColor(.black)
            }
            .frame(width: 14, height: 14)
            .help(store.nodeMissing ? t(.nodeMissingHelp) : issueText(store.refreshIssue) ?? "")
        }
    }

    private var compactOrb: some View {
        let entries = ringEntries
        let vals = entries.filter { $0.active && $0.hasData }.map(\.pct)
        let hoverBadge: String? = store.isHovered && !vals.isEmpty
            ? "\(Int(round(store.barModeLeft ? (vals.min() ?? 0) : (vals.max() ?? 0))))%"
            : nil

        let dim = store.orbSize.orbDimension
        let radius = store.orbSize.cornerRadius

        return ZStack(alignment: .topTrailing) {
            ZStack {
                VisualEffectGlass(material: .hudWindow, cornerRadius: radius)
                RoundedRectangle(cornerRadius: radius)
                    .fill(Color(red: 0.08, green: 0.10, blue: 0.15).opacity(0.64))
                RoundedRectangle(cornerRadius: radius)
                    .strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(store.isHovered ? 0.38 : 0.20), Color.white.opacity(0.06)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 1.2
                    )

                ConcentricRingsView(
                    entries: entries,
                    size: store.orbSize.ringSize,
                    showSparkle: hoverBadge == nil,
                    centerText: hoverBadge
                )
            }
            issueBadge.offset(x: 3, y: -3)
        }
        .frame(width: dim, height: dim)
        .shadow(color: .black.opacity(0.38), radius: 10, x: 0, y: 5)
        .scaleEffect(store.isHovered ? 1.03 : 1.0)
        .animation(.easeOut(duration: 0.14), value: store.isHovered)
        .onHover { store.isHovered = $0 }
        .padding(8)
    }

    private var compactMiniBar: some View {
        let active = store.activeSlots
        let size = store.orbSize
        let h = size.barHeight

        return ZStack(alignment: .topTrailing) {
            ZStack {
                VisualEffectGlass(material: .hudWindow, cornerRadius: h / 2)
                Capsule()
                    .fill(Color(red: 0.08, green: 0.10, blue: 0.15).opacity(0.70))
                Capsule()
                    .strokeBorder(Color.white.opacity(store.isHovered ? 0.34 : 0.18), lineWidth: 1.1)

                HStack(spacing: OrbSize.barItemGap) {
                    ForEach(active) { slot in
                        let win = store.windowForSlot(slot)
                        let pct = store.displayPct(for: win)
                        let col = store.alertColor(for: win, fallback: Color(hex: slot.colorHex))
                        HStack(spacing: OrbSize.barInnerGap) {
                            MiniDonutRing(pct: pct ?? 0, color: col, size: size.barRing)
                            Text(UsageFmt.shortProvider(slot.provider))
                                .font(.system(size: size.barNameFont, weight: .medium))
                                .foregroundColor(.white.opacity(0.75))
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                            Text(store.pctText(win))
                                .font(.system(size: size.barPctFont, weight: .bold, design: .rounded))
                                .foregroundColor(pct != nil ? col : .white.opacity(0.4))
                                .lineLimit(1)
                                .fixedSize()
                                .layoutPriority(1)
                        }
                        .help(store.slotHelp(slot, win))
                    }
                }
                .padding(.horizontal, OrbSize.barPadding)
            }
            issueBadge.offset(x: 2, y: -2)
        }
        .frame(height: h)
        .shadow(color: .black.opacity(0.38), radius: 10, x: 0, y: 5)
        .onHover { store.isHovered = $0 }
        .padding(8)
    }

    private var expandedCard: some View {
        ZStack {
            VisualEffectGlass(material: .hudWindow, cornerRadius: 18)
            RoundedRectangle(cornerRadius: 18)
                .fill(Color(red: 0.09, green: 0.11, blue: 0.16).opacity(0.84))
            RoundedRectangle(cornerRadius: 18)
                .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)

            VStack(spacing: 9) {
                // Header (drag to move, double-click to collapse)
                HStack(spacing: 6) {
                    ZStack(alignment: .leading) {
                        WindowDragHandle(
                            onDoubleClick: { store.setExpanded(false, force: true) },
                            onDragFinished: onHeaderDragged
                        )
                        HStack(spacing: 5) {
                            Image(systemName: "line.3.horizontal")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundColor(.white.opacity(0.4))
                            Text("QuotaRings")
                                .font(.system(size: 13, weight: .bold))
                                .foregroundColor(.white)
                        }
                        .allowsHitTesting(false)
                    }
                    .frame(height: 24)

                    Button(action: { store.isPinned.toggle() }) {
                        Image(systemName: store.isPinned ? "pin.fill" : "pin")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(store.isPinned ? Color(hex: "#60a5fa") : .white.opacity(0.65))
                            .padding(5)
                            .background(Color.white.opacity(store.isPinned ? 0.18 : 0.10))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .help(store.isPinned ? t(.pinnedOpen) : t(.pinOpen))

                    Button(action: { store.refreshNow(force: true) }) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(.white)
                            .rotationEffect(.degrees(store.isRefreshing ? 360 : 0))
                            .animation(store.isRefreshing ? .linear(duration: 0.8).repeatForever(autoreverses: false) : .default, value: store.isRefreshing)
                            .padding(5)
                            .background(Color.white.opacity(0.10))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isRefreshing)
                    .help(t(.refreshNow))

                    Button(action: { store.setExpanded(false, force: true) }) {
                        Image(systemName: "minus.circle.fill")
                            .font(.system(size: 15))
                            .foregroundColor(.white.opacity(0.75))
                    }
                    .buttonStyle(.plain)
                    .help(t(.collapseHelp))
                }

                // Segmented Tabs: Details | Customize
                HStack(spacing: 3) {
                    tabButton(t(.details), tab: .details)
                    tabButton(t(.customize), tab: .customize)
                }
                .padding(2)
                .background(Color.white.opacity(0.08))
                .cornerRadius(8)

                if store.activeTab == .details {
                    detailsTabContent
                } else {
                    customizeTabContent
                }

                // Footer + visible bottom-right Resize Grip
                HStack(spacing: 8) {
                    Button(action: { store.barModeLeft.toggle() }) {
                        Text(store.barModeLeft ? t(.modeLeft) : t(.modeUsed))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.white.opacity(0.85))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.10))
                            .cornerRadius(5)
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    Button(action: onHide) {
                        Text(t(.hide))
                            .font(.system(size: 10.5))
                            .foregroundColor(.white.opacity(0.6))
                    }
                    .buttonStyle(.plain)

                    Text("·").foregroundColor(.white.opacity(0.3))

                    Button(action: onQuit) {
                        Text(t(.quit))
                            .font(.system(size: 10.5))
                            .foregroundColor(.white.opacity(0.6))
                    }
                    .buttonStyle(.plain)

                    // Visible Corner Resize Handle
                    ZStack {
                        WindowResizeGrip(onResizeFinished: onManualResized)
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundColor(.white.opacity(0.45))
                            .allowsHitTesting(false)
                    }
                    .frame(width: 18, height: 18)
                    .background(Color.white.opacity(0.07))
                    .cornerRadius(4)
                    .help(t(.resizeHelp))
                }
            }
            .padding(12)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .shadow(color: .black.opacity(0.45), radius: 16, x: 0, y: 7)
        .padding(8)
    }

    private func tabButton(_ title: String, tab: DesktopTab) -> some View {
        let active = store.activeTab == tab
        return Button(action: { store.activeTab = tab }) {
            Text(title)
                .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                .foregroundColor(active ? .white : .white.opacity(0.6))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
                .background(active ? Color(hex: "#2563eb") : Color.clear)
                .cornerRadius(6)
        }
        .buttonStyle(.plain)
    }

    private func issueText(_ issue: RefreshIssue?) -> String? {
        switch issue {
        case .none: return nil
        case .nodeMissing: return t(.nodeMissingBody)
        case .helperMissing: return t(.helperMissing)
        case .timedOut: return t(.refreshTimedOut)
        case .launchFailed(let msg): return t(.refreshLaunchFailed, msg)
        case .helperFailed(let code): return t(.refreshHelperFailed, String(code))
        }
    }

    // MARK: Details Tab

    private func canRetry(_ issue: RefreshIssue) -> Bool {
        switch issue {
        case .nodeMissing, .timedOut, .helperFailed: return true
        case .helperMissing, .launchFailed: return false
        }
    }

    @ViewBuilder
    private var issueBanner: some View {
        if let issue = store.refreshIssue, let body = issueText(issue) {
            HStack(alignment: .top, spacing: 7) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#f59e0b"))
                VStack(alignment: .leading, spacing: 3) {
                    if issue == .nodeMissing {
                        Text(t(.nodeMissingTitle))
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(.white)
                    }
                    Text(body)
                        .font(.system(size: 10))
                        .foregroundColor(.white.opacity(0.75))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if canRetry(issue) {
                    Button(action: { store.retryNodeDiscovery() }) {
                        Text(t(.retry))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.14))
                            .cornerRadius(5)
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isRefreshing)
                }
            }
            .padding(8)
            .background(Color(hex: "#f59e0b").opacity(0.12))
            .cornerRadius(9)
        }
    }

    private var detailsTabContent: some View {
        let nowMs = store.now.timeIntervalSince1970 * 1000.0
        return VStack(spacing: 9) {
            issueBanner

            // Hero 3-ring + live legend for configured slots
            HStack(spacing: 12) {
                ConcentricRingsView(entries: ringEntries, size: 74)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(store.activeSlots) { slot in
                        heroSlotRow(slot)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(10)
            .background(Color.white.opacity(0.05))
            .cornerRadius(12)

            ScrollView(.vertical, showsIndicators: true) {
                VStack(spacing: 7) {
                    ForEach(store.providers.filter { !$0.windows.isEmpty || !$0.notInstalled || $0.id == "claude" }) { p in
                        providerMiniCard(p, nowMs: nowMs)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func heroSlotRow(_ slot: RingSlotConfig) -> some View {
        let win = store.windowForSlot(slot)
        let pct = store.displayPct(for: win)
        let col = store.alertColor(for: win, fallback: Color(hex: slot.colorHex))
        let reset = (win?.stale == false ? win?.resetsAt : nil).map { UsageFmt.at($0, now: store.now) } ?? ""
        let title = HStack(spacing: 5) {
            Circle().fill(col).frame(width: 7, height: 7)
            Text(UsageFmt.shortProvider(slot.provider))
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            Text("(\(store.slotTag(slot, win)))")
                .font(.system(size: 10))
                .foregroundColor(.white.opacity(0.5))
                .lineLimit(1)
                .fixedSize()
            Spacer(minLength: 4)
            Text(store.pctText(win))
                .font(.system(size: 12, weight: .bold, design: .rounded))
                .foregroundColor(pct != nil ? col : .white.opacity(0.4))
                .lineLimit(1)
                .fixedSize()
                .layoutPriority(1)
        }
        let time = Text(reset)
            .font(.system(size: 10).monospacedDigit())
            .foregroundColor(.white.opacity(0.5))
            .lineLimit(1)
            .fixedSize()
        return Group {
            if reset.isEmpty {
                title
            } else {
                // 한 줄에 다 들어가지 않으면(좁은 카드, 날짜가 붙은 시각) 리셋 시각을 아랫줄로 내린다.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 5) {
                        title
                        time
                    }
                    VStack(alignment: .trailing, spacing: 1) {
                        title
                        time
                    }
                }
            }
        }
        .help(store.slotHelp(slot, win))
    }

    private func claudeWaitingText(_ p: ProviderMetric) -> String {
        if store.claudePollActive { return t(.waitingClaudePoll) }
        return store.claudeCliPoll && p.notInstalled ? t(.claudeNoCli) : t(.waitingClaude)
    }

    @ViewBuilder
    private func planBadge(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 9.5))
            .foregroundColor(.white.opacity(0.65))
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Color.white.opacity(0.08))
            .cornerRadius(4)
            .help(text)
    }

    private func cardHeader(_ p: ProviderMetric, nowMs: Double) -> some View {
        let name = HStack(spacing: 6) {
            Circle().fill(p.accent).frame(width: 7, height: 7)
            Text(p.name)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        let ago = Text(p.fetchedAt.map { UsageFmt.ago(nowMs - $0, t) } ?? t(.noData))
            .font(.system(size: 9.5))
            .foregroundColor(.white.opacity(0.45))
            .lineLimit(1)
            .fixedSize()
            .layoutPriority(1)
        let badge = p.badge ?? ""
        return Group {
            if badge.isEmpty {
                HStack(spacing: 6) {
                    name
                    Spacer(minLength: 4)
                    ago
                }
            } else {
                // 이름·배지·시각이 한 줄에 다 들어가지 않으면 배지를 아랫줄로 내린다.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) {
                        name
                        planBadge(badge)
                        Spacer(minLength: 4)
                        ago
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            name
                            Spacer(minLength: 4)
                            ago
                        }
                        planBadge(badge).padding(.leading, 13)
                    }
                }
            }
        }
    }

    private func providerMiniCard(_ p: ProviderMetric, nowMs: Double) -> some View {
        let errText = t.errorText(p.errorCode) ?? p.error
        return VStack(alignment: .leading, spacing: 5) {
            cardHeader(p, nowMs: nowMs)
            if p.windows.isEmpty {
                Text(errText ?? (p.id == "claude" ? claudeWaitingText(p) : t(.noCache)))
                    .font(.system(size: 10))
                    .foregroundColor(.white.opacity(0.5))
                    .fixedSize(horizontal: false, vertical: true)
                    .help(p.error ?? "")
            } else {
                if let errText {
                    Text(errText)
                        .font(.system(size: 9.5))
                        .foregroundColor(Color(hex: "#f59e0b").opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                        .help(p.error ?? "")
                }
                ForEach(p.windows) { w in
                    windowRow(w, accent: p.accent, nowMs: nowMs)
                }
            }
            if p.id == "claude" {
                claudeHookSection
            }
        }
        .padding(8)
        .background(Color.white.opacity(0.05))
        .cornerRadius(9)
    }

    private func windowRow(_ w: WindowMetric, accent: Color, nowMs: Double) -> some View {
        let pct = store.displayPct(for: w)
        return VStack(spacing: 3) {
            HStack(spacing: 5) {
                Text(t.windowLabel(w.name))
                    .font(.system(size: 10.5))
                    .foregroundColor(.white.opacity(0.75))
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 4)
                if let pct {
                    Text("\(store.barModeLeft ? t(.left) : t(.used)) \(Int(round(pct)))%")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                        .fixedSize()
                        .layoutPriority(1)
                } else {
                    Text("–")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(.white.opacity(0.45))
                    if w.stale {
                        Text("· \(t(.staleNote))")
                            .font(.system(size: 10))
                            .foregroundColor(.white.opacity(0.45))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }
                }
                if !w.stale, let r = w.resetsAt {
                    Text("· \(UsageFmt.rel(r - nowMs, t))")
                        .font(.system(size: 10))
                        .foregroundColor(.white.opacity(0.5))
                        .lineLimit(1)
                        .fixedSize()
                        .layoutPriority(1)
                }
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.12))
                    if let pct {
                        Capsule()
                            .fill(store.alertColor(for: w, fallback: accent))
                            .frame(width: max(0, geo.size.width * CGFloat(pct / 100.0)))
                    }
                }
            }
            .frame(height: 5)
        }
    }

    // MARK: Claude Code hook (connect / update)

    @ViewBuilder
    private var claudeHookSection: some View {
        let status = store.hookStatus
        VStack(alignment: .leading, spacing: 4) {
            Divider().background(Color.white.opacity(0.12))
            HStack(alignment: .center, spacing: 6) {
                hookStatusLine(status)
                Spacer(minLength: 4)
                if store.hookBusy {
                    ProgressView().controlSize(.mini)
                } else if let label = hookButtonLabel(status) {
                    Button(action: { store.connectClaudeHookTapped() }) {
                        Text(label)
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Color(hex: "#2563eb"))
                            .cornerRadius(5)
                    }
                    .buttonStyle(.plain)
                } else if status == "no_node" {
                    Button(action: { store.retryNodeDiscovery() }) {
                        Text(t(.retry))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.14))
                            .cornerRadius(5)
                    }
                    .buttonStyle(.plain)
                }
            }
            if let msg = store.hookMessage {
                Text(msg)
                    .font(.system(size: 9.5))
                    .foregroundColor(store.hookMessageIsError ? Color(hex: "#f87171") : Color(hex: "#34d399"))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func hookStatusLine(_ status: String?) -> some View {
        // CLI 자동 조회가 돌고 있으면 훅은 선택 사항이고, 훅에 문제가 있어도 수집은 계속된다.
        let polling = store.claudePollActive
        let note = polling ? " " + t(.hookPollNote) : ""
        let (text, color): (String, Color) = {
            switch status {
            case nil: return (t(.hookChecking), .white.opacity(0.5))
            case "connected": return ("✓ " + t(.hookConnected), Color(hex: "#34d399"))
            case "not_configured": return (polling ? t(.hookOptional) : t(.hookNotConfigured), .white.opacity(0.7))
            case "outdated": return (t(.hookOutdated) + note, Color(hex: "#fbbf24"))
            case "missing": return (t(.hookMissing) + note, Color(hex: "#fbbf24"))
            case "other": return (t(.hookOther, store.hookSettingsFile) + note, .white.opacity(0.7))
            case "invalid_json": return (t(.hookInvalidJson, store.hookSettingsFile) + note, Color(hex: "#f87171"))
            case "invalid_shape": return (t(.hookInvalidShape, store.hookSettingsFile) + note, Color(hex: "#f87171"))
            case "no_node": return (t(.hookNeedsNode), Color(hex: "#fbbf24"))
            case "helper_missing": return (t(.helperMissing), Color(hex: "#f87171"))
            default: return (t(.hookUnknown), .white.opacity(0.6))
            }
        }()
        return Text(text)
            .font(.system(size: 9.5))
            .foregroundColor(color)
            .fixedSize(horizontal: false, vertical: true)
            .help(store.hookCommand ?? "")
    }

    private func hookButtonLabel(_ status: String?) -> String? {
        switch status {
        case "not_configured": return t(.hookConnect)
        case "outdated", "missing": return t(.hookUpdate)
        case "other": return t(.hookReplace)
        default: return nil
        }
    }

    // MARK: Customize Tab (VS Code-style Ring & Widget Editor)

    private func chip(_ title: String, selected: Bool, bold: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 10.5, weight: selected ? (bold ? .bold : .semibold) : .regular))
                .foregroundColor(selected ? .white : .white.opacity(0.6))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(selected ? Color(hex: "#2563eb") : Color.white.opacity(0.08))
                .cornerRadius(5)
        }
        .buttonStyle(.plain)
    }

    private var customizeTabContent: some View {
        ScrollView(.vertical, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 10) {
                // Quick Presets
                VStack(alignment: .leading, spacing: 6) {
                    Text(t(.presets))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))
                    HStack(spacing: 5) {
                        presetChip(t(.presetDefault), id: "default")
                        presetChip(t(.preset5h), id: "5h")
                        presetChip(t(.presetMiniBar), id: "minibar")
                        presetChip(t(.presetClaude), id: "claude")
                    }
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)

                // Compact Style, Size & Opacity
                VStack(alignment: .leading, spacing: 8) {
                    Text(t(.appearance))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))

                    HStack {
                        Text(t(.style))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach(CompactStyle.allCases, id: \.self) { st in
                                chip(st.label(t), selected: store.compactStyle == st) { store.compactStyle = st }
                            }
                        }
                    }

                    HStack {
                        Text(t(.size))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach(OrbSize.allCases, id: \.self) { sz in
                                chip(sz.rawValue, selected: store.orbSize == sz, bold: true) { store.orbSize = sz }
                            }
                        }
                    }

                    HStack(spacing: 8) {
                        Text(t(.opacity, String(Int(round(store.widgetOpacity * 100)))))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                            .frame(width: 92, alignment: .leading)
                        Slider(value: $store.widgetOpacity, in: 0.45...1.0, step: 0.05)
                            .controlSize(.mini)
                    }

                    Toggle(isOn: $store.alwaysOnTop) {
                        Text(t(.alwaysOnTop))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.85))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.mini)

                    HStack {
                        Text(t(.language))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach(AppLanguage.allCases) { lang in
                                chip(languageName(lang), selected: store.language == lang) { store.language = lang }
                            }
                        }
                    }
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)

                // 3 Ring Slots Editor
                VStack(alignment: .leading, spacing: 7) {
                    Text(t(.ringSlots))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))

                    ForEach(0..<store.slots.count, id: \.self) { idx in
                        slotEditorRow(idx: idx)
                    }
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)

                // Alerts & Refresh
                VStack(alignment: .leading, spacing: 7) {
                    Text(t(.alertsPolling))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))

                    HStack {
                        Text(t(.warnDanger))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        // warn 은 항상 danger 보다 작게: 각 스테퍼 범위가 상대 값에 묶인다.
                        Stepper("\(store.warnAt)%", value: $store.warnAt, in: 5...max(5, store.dangerAt - 5), step: 5)
                            .font(.system(size: 10.5))
                            .controlSize(.mini)
                            .help(t(.warnHelp))
                        Stepper("\(store.dangerAt)%", value: $store.dangerAt, in: min(100, store.warnAt + 5)...100, step: 5)
                            .font(.system(size: 10.5))
                            .controlSize(.mini)
                            .help(t(.dangerHelp))
                    }

                    HStack {
                        Text(t(.refreshInterval))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach([30, 60, 120, 300], id: \.self) { sec in
                                Button(action: { store.refreshSeconds = sec }) {
                                    Text("\(sec)s")
                                        .font(.system(size: 10))
                                        .foregroundColor(store.refreshSeconds == sec ? .white : .white.opacity(0.6))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2.5)
                                        .background(store.refreshSeconds == sec ? Color(hex: "#2563eb") : Color.white.opacity(0.08))
                                        .cornerRadius(4)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    Toggle(isOn: $store.claudeCliPoll) {
                        Text(t(.claudePollToggle))
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.85))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .help(t(.claudePollHelp))

                    Button(action: { store.resetDefaults() }) {
                        Text(t(.resetAll))
                            .font(.system(size: 10.5))
                            .foregroundColor(.white.opacity(0.75))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                            .background(Color.white.opacity(0.08))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func languageName(_ lang: AppLanguage) -> String {
        switch lang {
        case .auto: return t(.langAuto)
        case .en: return "English"
        case .ko: return "한국어"
        }
    }

    private func presetChip(_ title: String, id: String) -> some View {
        Button(action: { store.applyPreset(id) }) {
            Text(title)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundColor(.white)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(Color.white.opacity(0.10))
                .cornerRadius(6)
        }
        .buttonStyle(.plain)
    }

    private func slotEditorRow(idx: Int) -> some View {
        let ringNames = [t(.ringOuter), t(.ringMiddle), t(.ringInner)]
        let slot = store.slots[idx]
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Circle().fill(Color(hex: slot.colorHex)).frame(width: 8, height: 8)
                Text(ringNames[idx])
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.white.opacity(0.85))
                    .frame(width: 46, alignment: .leading)

                Picker("", selection: Binding(
                    get: { store.slots[idx].provider },
                    set: { store.slots[idx].provider = $0 }
                )) {
                    Text("Claude").tag("claude")
                    Text("GPT").tag("codex")
                    Text("Gemini").tag("gemini")
                    Text("3P").tag("agy3p")
                    Text(t(.slotOff)).tag("none")
                }
                .labelsHidden()
                .controlSize(.mini)
                .frame(maxWidth: .infinity)

                Picker("", selection: Binding(
                    get: { store.slots[idx].window },
                    set: { store.slots[idx].window = $0 }
                )) {
                    Text("5h").tag("5h")
                    Text(t(.winWeekly)).tag("weekly")
                }
                .labelsHidden()
                .controlSize(.mini)
                .frame(width: 72)
                .disabled(slot.provider == "none")
            }

            HStack(spacing: 5) {
                Spacer().frame(width: 52)
                ForEach(SWATCH_HEXES, id: \.self) { hex in
                    Button(action: { store.slots[idx].colorHex = hex }) {
                        Circle()
                            .fill(Color(hex: hex))
                            .frame(width: 12, height: 12)
                            .overlay(
                                Circle().stroke(Color.white, lineWidth: slot.colorHex == hex ? 1.8 : 0)
                            )
                    }
                    .buttonStyle(.plain)
                }
                Spacer()
            }
        }
        .padding(7)
        .background(Color.white.opacity(0.04))
        .cornerRadius(7)
    }
}

// MARK: - Draggable Floating NSPanel (Zero Bounce-Back Bug!)

final class DraggableHostingView<Content: View>: NSHostingView<Content> {
    var onClick: (() -> Void)?
    var onDragFinished: ((NSPoint) -> Void)?
    var dragEnabled: () -> Bool = { true }

    private var downLocation: NSPoint?
    private var initialOrigin: NSPoint?
    private var didDrag = false

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if !dragEnabled() {
            downLocation = nil
            initialOrigin = nil
            didDrag = false
            super.mouseDown(with: event)
            return
        }
        downLocation = NSEvent.mouseLocation
        initialOrigin = window?.frame.origin
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard dragEnabled(), let start = downLocation, let orig = initialOrigin, let win = window else {
            super.mouseDragged(with: event)
            return
        }
        let cur = NSEvent.mouseLocation
        let dx = cur.x - start.x
        let dy = cur.y - start.y
        if hypot(dx, dy) > 4 {
            didDrag = true
            win.setFrameOrigin(NSPoint(x: orig.x + dx, y: orig.y + dy))
        }
    }

    override func mouseUp(with event: NSEvent) {
        // 핵심 버그 수정: compact 상태에서 시작한 mouseDown 이 아니면 절대로 onClick 을 쏘지 않는다!
        guard downLocation != nil else {
            super.mouseUp(with: event)
            return
        }
        let wasDrag = didDrag
        let curOrigin = window?.frame.origin
        downLocation = nil
        initialOrigin = nil
        didDrag = false

        if !dragEnabled() { return }
        if wasDrag {
            if let orig = curOrigin { onDragFinished?(orig) }
        } else {
            onClick?()
        }
    }
}

final class FloatingPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }
}

// MARK: - AppDelegate

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let store = UsageStore()
    private var panel: FloatingPanel!
    private var statusItem: NSStatusItem!
    private var widgetVisible = true
    private var outsideClickMonitor: Any?
    private var localKeyMonitor: Any?
    private var isProgrammaticResize = false

    private var compactSize: NSSize {
        store.orbSize.windowSize(for: store.compactStyle, slots: store.activeSlots)
    }

    private var savedExpandedSize: NSSize {
        let w = UserDefaults.standard.double(forKey: "qr.expW")
        let h = UserDefaults.standard.double(forKey: "qr.expH")
        return NSSize(
            width: w >= 280 && w <= 560 ? w : 326,
            height: h >= 320 && h <= 860 ? h : 510
        )
    }

    private func saveExpandedSize(_ sz: NSSize) {
        UserDefaults.standard.set(Double(sz.width), forKey: "qr.expW")
        UserDefaults.standard.set(Double(sz.height), forKey: "qr.expH")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupFloatingPanel()
        setupMenuBar()
        setupEventMonitors()

        store.onToggleExpand = { [weak self] expanded in
            self?.applyPanelMode(expanded: expanded)
        }
        store.onCompactLayoutChanged = { [weak self] in
            guard let self else { return }
            if !self.store.isExpanded {
                self.applyCompactSizeKeepingAnchor()
            }
            self.rebuildMenu()
        }
        store.onAlwaysOnTopChanged = { [weak self] onTop in
            self?.panel.level = onTop ? .floating : .normal
        }
        store.onStateChanged = { [weak self] in
            self?.rebuildMenu()
        }
    }

    private func setupFloatingPanel() {
        let initialOrigin = savedOrDefaultOrigin()
        let rect = NSRect(origin: initialOrigin, size: compactSize)
        panel = FloatingPanel(
            contentRect: rect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.delegate = self
        panel.level = store.alwaysOnTop ? .floating : .normal
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.onEscape = { [weak self] in
            self?.store.setExpanded(false, force: true)
        }

        let rootView = FloatingWidgetView(
            store: store,
            onQuit: { NSApp.terminate(nil) },
            onHide: { [weak self] in self?.setWidgetVisible(false) },
            onHeaderDragged: { [weak self] in self?.saveAnchorFromCurrentFrame() },
            onManualResized: { [weak self] sz in
                self?.saveExpandedSize(sz)
                self?.saveAnchorFromCurrentFrame()
            }
        )
        let host = DraggableHostingView(rootView: rootView)
        host.dragEnabled = { [weak self] in !(self?.store.isExpanded ?? false) }
        host.onClick = { [weak self] in self?.store.toggleExpanded() }
        host.onDragFinished = { [weak self] orig in self?.saveOrigin(orig) }
        panel.contentView = host
        panel.orderFrontRegardless()
    }

    private func setupEventMonitors() {
        outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.store.isExpanded, !self.store.isPinned else { return }
                let mouse = NSEvent.mouseLocation
                if !self.panel.frame.contains(mouse) {
                    self.store.setExpanded(false, force: true)
                }
            }
        }
        localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53, let self, self.store.isExpanded {
                self.store.setExpanded(false, force: true)
                return nil
            }
            return event
        }
    }

    func windowDidResize(_ notification: Notification) {
        guard !isProgrammaticResize, store.isExpanded else { return }
        saveExpandedSize(panel.frame.size)
        saveAnchorFromCurrentFrame()
    }

    private func saveAnchorFromCurrentFrame() {
        let f = panel.frame
        let cSz = compactSize
        let orbOrigin = NSPoint(x: f.maxX - cSz.width, y: f.minY)
        saveOrigin(orbOrigin)
    }

    private func applyCompactSizeKeepingAnchor() {
        let old = panel.frame
        let newSz = compactSize
        var newX = old.maxX - newSz.width
        var newY = old.minY
        if let vf = (panel.screen ?? NSScreen.main)?.visibleFrame {
            newX = max(vf.minX + 8, min(newX, vf.maxX - newSz.width - 8))
            newY = max(vf.minY + 8, min(newY, vf.maxY - newSz.height - 8))
        }
        isProgrammaticResize = true
        panel.minSize = newSz
        panel.maxSize = newSz
        panel.setFrame(NSRect(origin: NSPoint(x: newX, y: newY), size: newSz), display: true, animate: true)
        saveOrigin(NSPoint(x: newX, y: newY))
        isProgrammaticResize = false
    }

    private func applyPanelMode(expanded: Bool) {
        guard let panel = panel else { return }
        let oldFrame = panel.frame
        let newSize = expanded ? savedExpandedSize : compactSize
        var newX = oldFrame.maxX - newSize.width
        var newY = oldFrame.minY
        if let vf = (panel.screen ?? NSScreen.main)?.visibleFrame {
            newX = max(vf.minX + 8, min(newX, vf.maxX - newSize.width - 8))
            newY = max(vf.minY + 8, min(newY, vf.maxY - newSize.height - 8))
        }

        isProgrammaticResize = true
        if expanded {
            panel.styleMask = [.borderless, .nonactivatingPanel, .resizable]
            panel.minSize = NSSize(width: 280, height: 320)
            panel.maxSize = NSSize(width: 560, height: 860)
        } else {
            panel.styleMask = [.borderless, .nonactivatingPanel]
            panel.minSize = newSize
            panel.maxSize = newSize
        }
        let target = NSRect(origin: NSPoint(x: newX, y: newY), size: newSize)
        panel.setFrame(target, display: true, animate: true)
        if !expanded { saveOrigin(target.origin) }
        isProgrammaticResize = false
    }

    private func defaultBottomRightOrigin() -> NSPoint {
        let vf = (NSScreen.main?.visibleFrame) ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        return NSPoint(x: vf.maxX - compactSize.width - 14, y: vf.minY + 14)
    }

    /// 저장된 위치를 연결된 모든 화면(NSScreen.screens)에 대해 검사한다.
    /// 저장된 프레임을 포함하거나 가장 많이 겹치는 화면에 두고, 그 화면의 visibleFrame 안으로 당긴다.
    /// 어느 화면과도 맞지 않을 때만(모니터 분리 등) 주 화면 기본 위치로 돌아간다.
    private func savedOrDefaultOrigin() -> NSPoint {
        guard let x = UserDefaults.standard.object(forKey: "qr.posX") as? Double,
              let y = UserDefaults.standard.object(forKey: "qr.posY") as? Double,
              x.isFinite, y.isFinite else {
            return defaultBottomRightOrigin()
        }
        let size = compactSize
        let saved = NSRect(x: x, y: y, width: size.width, height: size.height)
        let screens = NSScreen.screens
        var target: NSScreen? = screens.first(where: { $0.frame.contains(saved) })
        if target == nil {
            var bestArea: CGFloat = 0
            for s in screens {
                let inter = s.frame.intersection(saved)
                guard !inter.isNull else { continue }
                let area: CGFloat = inter.width * inter.height
                if area > bestArea {
                    bestArea = area
                    target = s
                }
            }
        }
        guard let screen = target else { return defaultBottomRightOrigin() }
        return clamp(saved, into: screen.visibleFrame).origin
    }

    private func clamp(_ rect: NSRect, into vf: NSRect, margin: CGFloat = 8) -> NSRect {
        var r = rect
        r.origin.x = max(vf.minX + margin, min(r.origin.x, vf.maxX - r.width - margin))
        r.origin.y = max(vf.minY + margin, min(r.origin.y, vf.maxY - r.height - margin))
        return r
    }

    private func saveOrigin(_ pt: NSPoint) {
        UserDefaults.standard.set(Double(pt.x), forKey: "qr.posX")
        UserDefaults.standard.set(Double(pt.y), forKey: "qr.posY")
    }

    private func setWidgetVisible(_ visible: Bool) {
        widgetVisible = visible
        if visible {
            panel.orderFrontRegardless()
        } else {
            store.setExpanded(false, force: true)
            panel.orderOut(nil)
        }
        rebuildMenu()
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.image = makeMenuBarRingsIcon()
            btn.toolTip = "QuotaRings"
        }
        rebuildMenu()
    }

    private func makeMenuBarRingsIcon() -> NSImage {
        let sz = NSSize(width: 18, height: 18)
        let img = NSImage(size: sz, flipped: false) { rect in
            let cx = rect.midX, cy = rect.midY
            let arcs: [(CGFloat, CGFloat, CGFloat)] = [
                (7.4, 90, -155),
                (4.9, 90, -210),
                (2.5, 90, -110),
            ]
            NSColor.black.withAlphaComponent(0.25).setStroke()
            for (r, _, _) in arcs {
                let bg = NSBezierPath(ovalIn: NSRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
                bg.lineWidth = 1.4
                bg.stroke()
            }
            NSColor.black.setStroke()
            for (r, startA, endA) in arcs {
                let p = NSBezierPath()
                p.appendArc(withCenter: NSPoint(x: cx, y: cy), radius: r, startAngle: startA, endAngle: endA, clockwise: true)
                p.lineWidth = 1.5
                p.lineCapStyle = .round
                p.stroke()
            }
            return true
        }
        img.isTemplate = true
        return img
    }

    private func rebuildMenu() {
        let t = store.t
        let menu = NSMenu()
        let titleItem = NSMenuItem(title: t(.menuTitle, store.barModeLeft ? t(.remaining) : t(.usedWord)), action: nil, keyEquivalent: "")
        titleItem.isEnabled = false
        menu.addItem(titleItem)

        if let issue = store.refreshIssue {
            let text: String
            switch issue {
            case .nodeMissing: text = t(.nodeMissingTitle)
            case .helperMissing: text = t(.helperMissing)
            case .timedOut: text = t(.refreshTimedOut)
            case .launchFailed(let msg): text = t(.refreshLaunchFailed, msg)
            case .helperFailed(let code): text = t(.refreshHelperFailed, String(code))
            }
            let warn = NSMenuItem(title: "⚠︎ " + text, action: #selector(menuExpandDetails), keyEquivalent: "")
            warn.target = self
            menu.addItem(warn)
        }

        for slot in store.activeSlots {
            let win = store.windowForSlot(slot)
            let pctStr = store.pctText(win)
            let resetStr = (win?.stale == false ? win?.resetsAt : nil).map { " (\(UsageFmt.at($0, now: store.now)))" } ?? ""
            let line = "\(UsageFmt.shortProvider(slot.provider))(\(store.slotTag(slot, win))):  \(pctStr)\(resetStr)"
            let item = NSMenuItem(title: line, action: #selector(menuExpandDetails), keyEquivalent: "")
            item.target = self
            let help = store.slotHelp(slot, win)
            if !help.isEmpty { item.toolTip = help }
            menu.addItem(item)
        }

        menu.addItem(.separator())

        let toggleItem = NSMenuItem(title: widgetVisible ? t(.hideWidget) : t(.showWidget), action: #selector(menuToggleWidget), keyEquivalent: "")
        toggleItem.target = self
        menu.addItem(toggleItem)

        let customizeItem = NSMenuItem(title: t(.customizeMenu), action: #selector(menuOpenCustomize), keyEquivalent: ",")
        customizeItem.target = self
        menu.addItem(customizeItem)

        let styleItem = NSMenuItem(title: store.compactStyle == .orb ? t(.switchToBar) : t(.switchToOrb), action: #selector(menuToggleStyle), keyEquivalent: "")
        styleItem.target = self
        menu.addItem(styleItem)

        let modeItem = NSMenuItem(title: store.barModeLeft ? t(.switchToUsed) : t(.switchToRemaining), action: #selector(menuToggleMode), keyEquivalent: "")
        modeItem.target = self
        menu.addItem(modeItem)

        let resetPosItem = NSMenuItem(title: t(.resetPosition), action: #selector(menuResetPosition), keyEquivalent: "")
        resetPosItem.target = self
        menu.addItem(resetPosItem)

        let refreshItem = NSMenuItem(title: t(.refreshNow), action: #selector(menuRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: t(.quitApp), action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func menuExpandDetails() {
        store.activeTab = .details
        setWidgetVisible(true)
        store.setExpanded(true, force: true)
    }

    @objc private func menuOpenCustomize() {
        store.activeTab = .customize
        setWidgetVisible(true)
        store.setExpanded(true, force: true)
    }

    @objc private func menuToggleWidget() {
        setWidgetVisible(!widgetVisible)
    }

    @objc private func menuToggleStyle() {
        store.compactStyle = store.compactStyle == .orb ? .pillBar : .orb
        rebuildMenu()
    }

    @objc private func menuToggleMode() {
        store.barModeLeft.toggle()
        rebuildMenu()
    }

    @objc private func menuResetPosition() {
        UserDefaults.standard.removeObject(forKey: "qr.expW")
        UserDefaults.standard.removeObject(forKey: "qr.expH")
        // 위치와 펼친 창 크기만 초기화한다. orbSize 등 모양 설정은 "Reset All" 에서만 바뀐다.
        store.setExpanded(false, force: true)
        let pt = defaultBottomRightOrigin()
        saveOrigin(pt)
        isProgrammaticResize = true
        panel.setFrame(NSRect(origin: pt, size: compactSize), display: true, animate: true)
        isProgrammaticResize = false
        setWidgetVisible(true)
    }

    @objc private func menuRefresh() {
        store.refreshNow(force: true)
    }

    @objc private func menuQuit() {
        NSApp.terminate(nil)
    }
}

// MARK: - Entry Point

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
