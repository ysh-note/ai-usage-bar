import AppKit
import SwiftUI

// MARK: - Cache Models (~/.cache/ai-usage-bar/*.json)

struct CacheWindow: Decodable {
    let used: Double?
    let resetsAt: Double?
}

struct CacheProvider: Decodable {
    let windows: [String: CacheWindow]?
    let plan: String?
    let group: String?
}

struct CacheFile: Decodable {
    let checkedAt: Double?
    let fetchedAt: Double?
    let error: String?
    let notInstalled: Bool?
    let providers: [String: CacheProvider]?
}

struct WindowMetric: Identifiable {
    let id: String
    let name: String
    let label: String
    let used: Double
    let resetsAt: Double?

    var left: Double { max(0, min(100, 100 - used)) }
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
    let notInstalled: Bool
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

    var label: String {
        switch self {
        case .orb: return "3-Ring Orb"
        case .pillBar: return "Mini Bar"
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

    func windowSize(for style: CompactStyle, activeCount: Int) -> NSSize {
        switch style {
        case .orb:
            let d = orbDimension + 16
            return NSSize(width: d, height: d)
        case .pillBar:
            let count = max(1, activeCount)
            let perSlot: CGFloat = self == .small ? 76 : self == .medium ? 88 : 100
            let h: CGFloat = self == .small ? 36 : self == .medium ? 42 : 48
            return NSSize(width: CGFloat(count) * perSlot + 32, height: h + 16)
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
    static func rel(_ ms: Double) -> String {
        if ms <= 0 { return "0m" }
        let mins = Int(ms / 60000.0)
        let d = mins / 1440
        let h = (mins % 1440) / 60
        let m = mins % 60
        if d >= 1 { return "\(d)d \(h)h" }
        if h >= 1 { return "\(h)h \(m)m" }
        return "\(m)m"
    }

    static func ago(_ ms: Double) -> String {
        if ms < 60000 { return "just now" }
        return "\(rel(ms)) ago"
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
    @Published var warnAt: Int = {
        let v = UserDefaults.standard.object(forKey: "qr.warnAt") as? Int
        return v ?? 70
    }() {
        didSet { UserDefaults.standard.set(warnAt, forKey: "qr.warnAt") }
    }
    @Published var dangerAt: Int = {
        let v = UserDefaults.standard.object(forKey: "qr.dangerAt") as? Int
        return v ?? 90
    }() {
        didSet { UserDefaults.standard.set(dangerAt, forKey: "qr.dangerAt") }
    }
    @Published var refreshSeconds: Int = {
        let v = UserDefaults.standard.integer(forKey: "qr.refreshSeconds")
        return v >= 15 ? v : 60
    }() {
        didSet { UserDefaults.standard.set(refreshSeconds, forKey: "qr.refreshSeconds"); restartRefreshTimer() }
    }
    @Published var alwaysOnTop: Bool = UserDefaults.standard.object(forKey: "qr.alwaysOnTop") as? Bool ?? true {
        didSet { UserDefaults.standard.set(alwaysOnTop, forKey: "qr.alwaysOnTop"); onAlwaysOnTopChanged?(alwaysOnTop) }
    }
    @Published var isPinned: Bool = UserDefaults.standard.object(forKey: "qr.isPinned") as? Bool ?? false {
        didSet { UserDefaults.standard.set(isPinned, forKey: "qr.isPinned") }
    }
    @Published var activeTab: DesktopTab = .details
    @Published var isExpanded: Bool = false
    @Published var isRefreshing: Bool = false
    @Published var isHovered: Bool = false
    @Published var now: Date = Date()

    var onToggleExpand: ((Bool) -> Void)?
    var onCompactLayoutChanged: (() -> Void)?
    var onAlwaysOnTopChanged: ((Bool) -> Void)?
    var onStateChanged: (() -> Void)?

    private let cacheDir: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".cache/ai-usage-bar", isDirectory: true)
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

    init() {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        reloadFromCache()
        startWatching()
        startTimers()
        refreshNow(force: false)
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

    func resetDefaults() {
        slots = RingSlotConfig.defaults
        barModeLeft = true
        compactStyle = .orb
        orbSize = .medium
        widgetOpacity = 0.96
        warnAt = 70
        dangerAt = 90
        refreshSeconds = 60
        alwaysOnTop = true
    }

    func reloadFromCache() {
        let nowDate = Date()
        let nowMs = nowDate.timeIntervalSince1970 * 1000.0
        self.now = nowDate

        let sourceNames = ["claude", "codex", "agy"]
        var parsedFiles: [String: CacheFile] = [:]
        let decoder = JSONDecoder()

        for src in sourceNames {
            let fileURL = cacheDir.appendingPathComponent("\(src).json")
            if let data = try? Data(contentsOf: fileURL),
               let parsed = try? decoder.decode(CacheFile.self, from: data) {
                parsedFiles[src] = parsed
            }
        }

        let specs: [(id: String, name: String, short: String, src: String, color: Color)] = [
            ("claude", "Claude", "Claude", "claude", Color(hex: "#f59e0b")),
            ("codex", "GPT (Codex)", "GPT", "codex", Color(hex: "#10b981")),
            ("gemini", "Gemini (Antigravity)", "Gemini", "agy", Color(hex: "#a78bfa")),
            ("agy3p", "Antigravity 3P", "3P", "agy", Color(hex: "#38bdf8")),
        ]
        let winOrder = ["5h", "daily", "weekly"]
        let winLabels = ["5h": "5-Hour", "daily": "Daily", "weekly": "Weekly"]

        var result: [ProviderMetric] = []
        for s in specs {
            let file = parsedFiles[s.src]
            let rawProv = file?.providers?[s.id]
            let rawWins = rawProv?.windows ?? [:]
            let sortedKeys = rawWins.keys.sorted { a, b in
                (winOrder.firstIndex(of: a) ?? 99) < (winOrder.firstIndex(of: b) ?? 99)
            }
            let wins: [WindowMetric] = sortedKeys.compactMap { key in
                guard let w = rawWins[key], let rawUsed = w.used else { return nil }
                if let r = w.resetsAt, r <= nowMs {
                    return WindowMetric(id: key, name: key, label: winLabels[key] ?? key, used: 0, resetsAt: nil)
                }
                return WindowMetric(id: key, name: key, label: winLabels[key] ?? key, used: rawUsed, resetsAt: w.resetsAt)
            }
            result.append(ProviderMetric(
                id: s.id,
                name: s.name,
                shortName: s.short,
                source: s.src,
                badge: rawProv?.plan ?? rawProv?.group,
                accent: s.color,
                windows: wins,
                fetchedAt: file?.fetchedAt,
                error: file?.error,
                notInstalled: file?.notInstalled ?? false
            ))
        }

        self.providers = result
        onStateChanged?()
    }

    func windowForSlot(_ slot: RingSlotConfig) -> WindowMetric? {
        guard slot.provider != "none",
              let p = providers.first(where: { $0.id == slot.provider }) else { return nil }
        return p.windows.first(where: { $0.name == slot.window }) ?? p.windows.first
    }

    func displayPct(for win: WindowMetric?) -> Double {
        guard let w = win else { return 0 }
        return barModeLeft ? w.left : max(0, min(100, w.used))
    }

    func alertColor(for win: WindowMetric?, fallback: Color) -> Color {
        guard let w = win else { return fallback }
        if w.used >= Double(dangerAt) { return Color(hex: "#ef4444") }
        if w.used >= Double(warnAt) { return Color(hex: "#f59e0b") }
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
    }

    func toggleExpanded() {
        setExpanded(!isExpanded)
    }

    func refreshNow(force: Bool) {
        guard !isRefreshing else { return }
        guard let scriptPath = locateHelperScript(), let nodePath = locateNodeBin() else {
            reloadFromCache()
            return
        }

        if !force {
            let nowMs = Date().timeIntervalSince1970 * 1000.0
            let minGapMs = Double(max(15, refreshSeconds - 10)) * 1000.0
            let recent = ["codex", "agy"].allSatisfy { src in
                let url = cacheDir.appendingPathComponent("\(src).json")
                if let data = try? Data(contentsOf: url),
                   let parsed = try? JSONDecoder().decode(CacheFile.self, from: data),
                   let checked = parsed.checkedAt {
                    return (nowMs - checked) < minGapMs
                }
                return false
            }
            if recent { return }
        }

        isRefreshing = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: nodePath)
            proc.arguments = [scriptPath]
            proc.standardOutput = Pipe()
            proc.standardError = Pipe()
            try? proc.run()
            proc.waitUntilExit()
            DispatchQueue.main.async {
                self?.isRefreshing = false
                self?.reloadFromCache()
            }
        }
    }

    private func locateHelperScript() -> String? {
        if let res = Bundle.main.resourceURL {
            let bundled = res.appendingPathComponent("helper/bin/ai-usage.js").path
            if FileManager.default.fileExists(atPath: bundled) { return bundled }
        }
        let devFallback = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("dev/tools/ai-usage-bar/bin/ai-usage.js").path
        if FileManager.default.fileExists(atPath: devFallback) { return devFallback }
        return nil
    }

    private func locateNodeBin() -> String? {
        let candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".volta/bin/node").path,
            "/usr/bin/node",
        ]
        for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
            return c
        }
        return nil
    }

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
        let interval = TimeInterval(max(15, refreshSeconds))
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

    private var ringEntries: [RingEntry] {
        store.slots.map { slot in
            let active = slot.provider != "none"
            let win = store.windowForSlot(slot)
            let baseColor = Color(hex: slot.colorHex)
            return RingEntry(
                active: active,
                hasData: win != nil,
                pct: store.displayPct(for: win),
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

    private var compactOrb: some View {
        let entries = ringEntries
        let vals = entries.filter { $0.active && $0.hasData }.map(\.pct)
        let hoverBadge: String? = store.isHovered && !vals.isEmpty
            ? "\(Int(round(store.barModeLeft ? (vals.min() ?? 0) : (vals.max() ?? 0))))%"
            : nil

        let dim = store.orbSize.orbDimension
        let radius = store.orbSize.cornerRadius

        return ZStack {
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
        .frame(width: dim, height: dim)
        .shadow(color: .black.opacity(0.38), radius: 10, x: 0, y: 5)
        .scaleEffect(store.isHovered ? 1.03 : 1.0)
        .animation(.easeOut(duration: 0.14), value: store.isHovered)
        .onHover { store.isHovered = $0 }
        .padding(8)
    }

    private var compactMiniBar: some View {
        let active = store.activeSlots
        let h: CGFloat = store.orbSize == .small ? 36 : store.orbSize == .medium ? 42 : 48
        let fontSz: CGFloat = store.orbSize == .small ? 11 : store.orbSize == .medium ? 12 : 13
        let ringSz: CGFloat = store.orbSize == .small ? 13 : store.orbSize == .medium ? 15 : 17

        return ZStack {
            VisualEffectGlass(material: .hudWindow, cornerRadius: h / 2)
            Capsule()
                .fill(Color(red: 0.08, green: 0.10, blue: 0.15).opacity(0.70))
            Capsule()
                .strokeBorder(Color.white.opacity(store.isHovered ? 0.34 : 0.18), lineWidth: 1.1)

            HStack(spacing: 10) {
                ForEach(active) { slot in
                    let win = store.windowForSlot(slot)
                    let pct = store.displayPct(for: win)
                    let col = store.alertColor(for: win, fallback: Color(hex: slot.colorHex))
                    HStack(spacing: 4) {
                        MiniDonutRing(pct: win != nil ? pct : 0, color: col, size: ringSz)
                        Text(UsageFmt.shortProvider(slot.provider))
                            .font(.system(size: fontSz - 1, weight: .medium))
                            .foregroundColor(.white.opacity(0.75))
                        Text(win != nil ? "\(Int(round(pct)))%" : "–")
                            .font(.system(size: fontSz, weight: .bold, design: .rounded))
                            .foregroundColor(win != nil ? col : .white.opacity(0.4))
                    }
                }
            }
            .padding(.horizontal, 12)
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
                    .help(store.isPinned ? "Pinned open" : "Pin open")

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

                    Button(action: { store.setExpanded(false, force: true) }) {
                        Image(systemName: "minus.circle.fill")
                            .font(.system(size: 15))
                            .foregroundColor(.white.opacity(0.75))
                    }
                    .buttonStyle(.plain)
                    .help("Collapse to mini widget (Esc)")
                }

                // Segmented Tabs: Details | Customize
                HStack(spacing: 3) {
                    tabButton("Details", tab: .details)
                    tabButton("Customize", tab: .customize)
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
                        Text(store.barModeLeft ? "Mode: Left ⇄" : "Mode: Used ⇄")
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
                        Text("Hide")
                            .font(.system(size: 10.5))
                            .foregroundColor(.white.opacity(0.6))
                    }
                    .buttonStyle(.plain)

                    Text("·").foregroundColor(.white.opacity(0.3))

                    Button(action: onQuit) {
                        Text("Quit")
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
                    .help("Drag to resize window")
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

    // MARK: Details Tab

    private var detailsTabContent: some View {
        let nowMs = store.now.timeIntervalSince1970 * 1000.0
        return VStack(spacing: 9) {
            // Hero 3-ring + live legend for configured slots
            HStack(spacing: 12) {
                ConcentricRingsView(entries: ringEntries, size: 74)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(store.activeSlots) { slot in
                        heroSlotRow(slot)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .background(Color.white.opacity(0.05))
            .cornerRadius(12)

            ScrollView(.vertical, showsIndicators: true) {
                VStack(spacing: 7) {
                    ForEach(store.providers.filter { !$0.windows.isEmpty || !$0.notInstalled }) { p in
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
        let wTag = slot.window == "weekly" ? "W" : slot.window
        let reset = win?.resetsAt.map { UsageFmt.at($0, now: store.now) } ?? ""
        return HStack(spacing: 5) {
            Circle().fill(col).frame(width: 7, height: 7)
            Text(UsageFmt.shortProvider(slot.provider))
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(.white)
            Text("(\(wTag))")
                .font(.system(size: 10))
                .foregroundColor(.white.opacity(0.5))
            Spacer(minLength: 4)
            Text(win != nil ? "\(Int(round(pct)))%" : "–")
                .font(.system(size: 12, weight: .bold, design: .rounded))
                .foregroundColor(win != nil ? col : .white.opacity(0.4))
            if !reset.isEmpty {
                Text(reset)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(.white.opacity(0.5))
            }
        }
    }

    private func providerMiniCard(_ p: ProviderMetric, nowMs: Double) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Circle().fill(p.accent).frame(width: 7, height: 7)
                Text(p.name)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(.white)
                if let badge = p.badge, !badge.isEmpty {
                    Text(badge)
                        .font(.system(size: 9.5))
                        .foregroundColor(.white.opacity(0.65))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.white.opacity(0.08))
                        .cornerRadius(4)
                }
                Spacer()
                Text(p.fetchedAt.map { UsageFmt.ago(nowMs - $0) } ?? "no data")
                    .font(.system(size: 9.5))
                    .foregroundColor(.white.opacity(0.45))
            }
            if p.windows.isEmpty {
                Text(p.error ?? (p.id == "claude" ? "Waiting for Claude Code response..." : "No cached data yet"))
                    .font(.system(size: 10))
                    .foregroundColor(.white.opacity(0.5))
            } else {
                ForEach(p.windows) { w in
                    let pct = store.displayPct(for: w)
                    VStack(spacing: 3) {
                        HStack {
                            Text(w.label)
                                .font(.system(size: 10.5))
                                .foregroundColor(.white.opacity(0.75))
                            Spacer()
                            Text("\(store.barModeLeft ? "Left" : "Used") \(Int(round(pct)))%")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundColor(.white)
                            if let r = w.resetsAt {
                                Text("· \(UsageFmt.rel(r - nowMs))")
                                    .font(.system(size: 10))
                                    .foregroundColor(.white.opacity(0.5))
                            }
                        }
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(Color.white.opacity(0.12))
                                Capsule()
                                    .fill(store.alertColor(for: w, fallback: p.accent))
                                    .frame(width: max(0, geo.size.width * CGFloat(pct / 100.0)))
                            }
                        }
                        .frame(height: 5)
                    }
                }
            }
        }
        .padding(8)
        .background(Color.white.opacity(0.05))
        .cornerRadius(9)
    }

    // MARK: Customize Tab (VS Code-style Ring & Widget Editor)

    private var customizeTabContent: some View {
        ScrollView(.vertical, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 10) {
                // Quick Presets
                VStack(alignment: .leading, spacing: 6) {
                    Text("Presets")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))
                    HStack(spacing: 5) {
                        presetChip("Default", id: "default")
                        presetChip("5h All", id: "5h")
                        presetChip("Mini Bar", id: "minibar")
                        presetChip("Claude", id: "claude")
                    }
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)

                // Compact Style, Size & Opacity
                VStack(alignment: .leading, spacing: 8) {
                    Text("Floating Widget Appearance")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))

                    HStack {
                        Text("Style")
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach(CompactStyle.allCases, id: \.self) { st in
                                Button(action: { store.compactStyle = st }) {
                                    Text(st.label)
                                        .font(.system(size: 10.5, weight: store.compactStyle == st ? .semibold : .regular))
                                        .foregroundColor(store.compactStyle == st ? .white : .white.opacity(0.6))
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(store.compactStyle == st ? Color(hex: "#2563eb") : Color.white.opacity(0.08))
                                        .cornerRadius(5)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    HStack {
                        Text("Size")
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach(OrbSize.allCases, id: \.self) { sz in
                                Button(action: { store.orbSize = sz }) {
                                    Text(sz.rawValue)
                                        .font(.system(size: 10.5, weight: store.orbSize == sz ? .bold : .regular))
                                        .foregroundColor(store.orbSize == sz ? .white : .white.opacity(0.6))
                                        .padding(.horizontal, 9)
                                        .padding(.vertical, 3)
                                        .background(store.orbSize == sz ? Color(hex: "#2563eb") : Color.white.opacity(0.08))
                                        .cornerRadius(5)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    HStack(spacing: 8) {
                        Text("Opacity \(Int(round(store.widgetOpacity * 100)))%")
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                            .frame(width: 82, alignment: .leading)
                        Slider(value: $store.widgetOpacity, in: 0.45...1.0, step: 0.05)
                            .controlSize(.mini)
                    }

                    Toggle(isOn: $store.alwaysOnTop) {
                        Text("Always on Top")
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.85))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                }
                .padding(9)
                .background(Color.white.opacity(0.05))
                .cornerRadius(10)

                // 3 Ring Slots Editor
                VStack(alignment: .leading, spacing: 7) {
                    Text("Ring Slots (Outer → Inner)")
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
                    Text("Alerts & Polling")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))

                    HStack {
                        Text("Warn / Danger")
                            .font(.system(size: 11))
                            .foregroundColor(.white.opacity(0.75))
                        Spacer()
                        Stepper("\(store.warnAt)%", value: $store.warnAt, in: 10...95, step: 5)
                            .font(.system(size: 10.5))
                            .controlSize(.mini)
                        Stepper("\(store.dangerAt)%", value: $store.dangerAt, in: 20...100, step: 5)
                            .font(.system(size: 10.5))
                            .controlSize(.mini)
                    }

                    HStack {
                        Text("Refresh Interval")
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

                    Button(action: { store.resetDefaults() }) {
                        Text("Reset All to Defaults")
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
        let ringNames = ["Outer", "Middle", "Inner"]
        let slot = store.slots[idx]
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Circle().fill(Color(hex: slot.colorHex)).frame(width: 8, height: 8)
                Text(ringNames[idx])
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.white.opacity(0.85))
                    .frame(width: 40, alignment: .leading)

                Picker("", selection: Binding(
                    get: { store.slots[idx].provider },
                    set: { store.slots[idx].provider = $0 }
                )) {
                    Text("Claude").tag("claude")
                    Text("GPT").tag("codex")
                    Text("Gemini").tag("gemini")
                    Text("3P").tag("agy3p")
                    Text("Off").tag("none")
                }
                .labelsHidden()
                .controlSize(.mini)
                .frame(maxWidth: .infinity)

                Picker("", selection: Binding(
                    get: { store.slots[idx].window },
                    set: { store.slots[idx].window = $0 }
                )) {
                    Text("5h").tag("5h")
                    Text("Weekly").tag("weekly")
                }
                .labelsHidden()
                .controlSize(.mini)
                .frame(width: 72)
                .disabled(slot.provider == "none")
            }

            HStack(spacing: 5) {
                Spacer().frame(width: 46)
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
        store.orbSize.windowSize(for: store.compactStyle, activeCount: store.activeSlots.count)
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

    private func savedOrDefaultOrigin() -> NSPoint {
        if let x = UserDefaults.standard.object(forKey: "qr.posX") as? Double,
           let y = UserDefaults.standard.object(forKey: "qr.posY") as? Double {
            let pt = NSPoint(x: x, y: y)
            if let vf = NSScreen.main?.visibleFrame, vf.insetBy(dx: -40, dy: -40).contains(pt) {
                return pt
            }
        }
        return defaultBottomRightOrigin()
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
        let menu = NSMenu()
        let titleItem = NSMenuItem(title: "QuotaRings (\(store.barModeLeft ? "Remaining" : "Used"))", action: nil, keyEquivalent: "")
        titleItem.isEnabled = false
        menu.addItem(titleItem)

        for slot in store.activeSlots {
            let win = store.windowForSlot(slot)
            let pctStr = win.map { "\(Int(round(store.displayPct(for: $0))))%" } ?? "–"
            let resetStr = win?.resetsAt.map { " (\(UsageFmt.at($0, now: store.now)))" } ?? ""
            let wTag = slot.window == "weekly" ? "W" : slot.window
            let line = "\(UsageFmt.shortProvider(slot.provider))(\(wTag)):  \(pctStr)\(resetStr)"
            let item = NSMenuItem(title: line, action: #selector(menuExpandDetails), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }

        menu.addItem(.separator())

        let toggleItem = NSMenuItem(title: widgetVisible ? "Hide Floating Widget" : "Show Floating Widget", action: #selector(menuToggleWidget), keyEquivalent: "")
        toggleItem.target = self
        menu.addItem(toggleItem)

        let customizeItem = NSMenuItem(title: "Customize Widget...", action: #selector(menuOpenCustomize), keyEquivalent: ",")
        customizeItem.target = self
        menu.addItem(customizeItem)

        let styleItem = NSMenuItem(title: store.compactStyle == .orb ? "Switch to Mini Bar" : "Switch to 3-Ring Orb", action: #selector(menuToggleStyle), keyEquivalent: "")
        styleItem.target = self
        menu.addItem(styleItem)

        let modeItem = NSMenuItem(title: store.barModeLeft ? "Switch to Used %" : "Switch to Remaining %", action: #selector(menuToggleMode), keyEquivalent: "")
        modeItem.target = self
        menu.addItem(modeItem)

        let resetPosItem = NSMenuItem(title: "Reset Position & Size", action: #selector(menuResetPosition), keyEquivalent: "")
        resetPosItem.target = self
        menu.addItem(resetPosItem)

        let refreshItem = NSMenuItem(title: "Refresh Now", action: #selector(menuRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "Quit QuotaRings", action: #selector(menuQuit), keyEquivalent: "q")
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
        store.orbSize = .medium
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
