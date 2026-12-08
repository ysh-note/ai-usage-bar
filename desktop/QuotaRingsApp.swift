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

    var windowSize: NSSize {
        let d = orbDimension + 16
        return NSSize(width: d, height: d)
    }
}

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
}

// MARK: - Store (File Watcher + Polling)

@MainActor
final class UsageStore: ObservableObject {
    @Published var providers: [ProviderMetric] = []
    @Published var barModeLeft: Bool = UserDefaults.standard.object(forKey: "qr.barModeLeft") as? Bool ?? true {
        didSet { UserDefaults.standard.set(barModeLeft, forKey: "qr.barModeLeft") }
    }
    @Published var orbSize: OrbSize = OrbSize(rawValue: UserDefaults.standard.string(forKey: "qr.orbSize") ?? "M") ?? .medium {
        didSet {
            UserDefaults.standard.set(orbSize.rawValue, forKey: "qr.orbSize")
            onOrbSizeChanged?(orbSize)
        }
    }
    @Published var isPinned: Bool = UserDefaults.standard.object(forKey: "qr.isPinned") as? Bool ?? false {
        didSet { UserDefaults.standard.set(isPinned, forKey: "qr.isPinned") }
    }
    @Published var isExpanded: Bool = false
    @Published var isRefreshing: Bool = false
    @Published var isHovered: Bool = false
    @Published var now: Date = Date()

    var onToggleExpand: ((Bool) -> Void)?
    var onOrbSizeChanged: ((OrbSize) -> Void)?
    var onStateChanged: (() -> Void)?

    private let cacheDir: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".cache/ai-usage-bar", isDirectory: true)
    private var dirFD: Int32 = -1
    private var watcher: DispatchSourceFileSystemObject?
    private var tickTimer: Timer?
    private var bgRefreshTimer: Timer?
    private var lastToggleAt: Date = .distantPast

    init() {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        reloadFromCache()
        startWatching()
        startTimers()
        refreshNow(force: false)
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
            ("claude", "Claude", "Claude", "claude", Color(red: 0.96, green: 0.62, blue: 0.07)),
            ("codex", "GPT (Codex)", "GPT", "codex", Color(red: 0.06, green: 0.73, blue: 0.51)),
            ("gemini", "Gemini (Antigravity)", "Gemini", "agy", Color(red: 0.65, green: 0.55, blue: 0.98)),
            ("agy3p", "Antigravity 3P", "3P", "agy", Color(red: 0.22, green: 0.74, blue: 0.97)),
        ]
        let winOrder = ["5h", "daily", "weekly"]
        let winLabels = ["5h": "5-Hour", "daily": "Daily", "weekly": "Weekly"]

        var result: [ProviderMetric] = []
        for s in specs {
            let file = parsedFiles[s.src]
            let rawProv = file?.providers?[s.id]
            let rawWins = rawProv?.windows ?? [:]
            let sortedKeys = rawWins.keys.sorted { a, b in
                let ia = winOrder.firstIndex(of: a) ?? 99
                let ib = winOrder.firstIndex(of: b) ?? 99
                return ia < ib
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

    func primaryWindow(for providerId: String) -> WindowMetric? {
        guard let p = providers.first(where: { $0.id == providerId }) else { return nil }
        if providerId == "claude" {
            return p.windows.first(where: { $0.name == "weekly" }) ?? p.windows.first
        }
        return p.windows.first(where: { $0.name == "5h" }) ?? p.windows.first
    }

    func displayPct(for win: WindowMetric?) -> Double {
        guard let w = win else { return 0 }
        return barModeLeft ? w.left : max(0, min(100, w.used))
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
            let recent = ["codex", "agy"].allSatisfy { src in
                let url = cacheDir.appendingPathComponent("\(src).json")
                if let data = try? Data(contentsOf: url),
                   let parsed = try? JSONDecoder().decode(CacheFile.self, from: data),
                   let checked = parsed.checkedAt {
                    return (nowMs - checked) < 50_000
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
        src.setCancelHandler { [fd = dirFD] in
            close(fd)
        }
        src.resume()
        watcher = src
    }

    private func startTimers() {
        tickTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.reloadFromCache() }
        }
        bgRefreshTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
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

// MARK: - Concentric 3-Ring Graphic

struct ConcentricRingsView: View {
    let claudePct: Double
    let codexPct: Double
    let geminiPct: Double
    let claudeHas: Bool
    let codexHas: Bool
    let geminiHas: Bool
    let size: CGFloat
    var showSparkle: Bool = true
    var centerText: String? = nil

    var body: some View {
        let scale = size / 100.0
        ZStack {
            ringLayer(radius: 42 * scale, lineWidth: 7.5 * scale, pct: claudeHas ? claudePct : 0,
                      c1: Color(red: 0.96, green: 0.62, blue: 0.04), c2: Color(red: 0.99, green: 0.83, blue: 0.30))
            ringLayer(radius: 31 * scale, lineWidth: 7.5 * scale, pct: codexHas ? codexPct : 0,
                      c1: Color(red: 0.06, green: 0.73, blue: 0.51), c2: Color(red: 0.20, green: 0.83, blue: 0.60))
            ringLayer(radius: 20 * scale, lineWidth: 7.0 * scale, pct: geminiHas ? geminiPct : 0,
                      c1: Color(red: 0.55, green: 0.36, blue: 0.96), c2: Color(red: 0.77, green: 0.71, blue: 0.99))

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

    private func ringLayer(radius: CGFloat, lineWidth: CGFloat, pct: Double, c1: Color, c2: Color) -> some View {
        let frac = max(0, min(1, pct / 100.0))
        return ZStack {
            Circle()
                .stroke(Color.white.opacity(0.13), lineWidth: lineWidth)
                .frame(width: radius * 2, height: radius * 2)
            if frac > 0.005 {
                Circle()
                    .trim(from: 0, to: frac)
                    .stroke(
                        AngularGradient(colors: [c1, c2, c1], center: .center, startAngle: .degrees(0), endAngle: .degrees(360)),
                        style: StrokeStyle(lineWidth: lineWidth, lineCap: frac >= 0.99 ? .butt : .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .frame(width: radius * 2, height: radius * 2)
                    .animation(.easeOut(duration: 0.35), value: frac)
            }
        }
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

// MARK: - Drag Handle Helper for Expanded Header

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

// MARK: - Main Floating Widget View

struct FloatingWidgetView: View {
    @ObservedObject var store: UsageStore
    var onQuit: () -> Void
    var onHide: () -> Void
    var onHeaderDragged: () -> Void

    var body: some View {
        Group {
            if store.isExpanded {
                expandedCard
            } else {
                compactOrb
            }
        }
        .preferredColorScheme(.dark)
    }

    private var compactOrb: some View {
        let cWin = store.primaryWindow(for: "claude")
        let gWin = store.primaryWindow(for: "codex")
        let mWin = store.primaryWindow(for: "gemini")
        let cPct = store.displayPct(for: cWin)
        let gPct = store.displayPct(for: gWin)
        let mPct = store.displayPct(for: mWin)

        let activePcts = [cWin != nil ? cPct : nil, gWin != nil ? gPct : nil, mWin != nil ? mPct : nil].compactMap { $0 }
        let hoverBadge: String? = store.isHovered && !activePcts.isEmpty
            ? "\(Int(round(store.barModeLeft ? (activePcts.min() ?? 0) : (activePcts.max() ?? 0))))%"
            : nil

        let dim = store.orbSize.orbDimension
        let radius = store.orbSize.cornerRadius

        return ZStack {
            VisualEffectGlass(material: .hudWindow, cornerRadius: radius)
            RoundedRectangle(cornerRadius: radius)
                .fill(Color(red: 0.08, green: 0.10, blue: 0.15).opacity(0.62))
            RoundedRectangle(cornerRadius: radius)
                .strokeBorder(
                    LinearGradient(
                        colors: [Color.white.opacity(store.isHovered ? 0.36 : 0.20), Color.white.opacity(0.06)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1.2
                )

            ConcentricRingsView(
                claudePct: cPct,
                codexPct: gPct,
                geminiPct: mPct,
                claudeHas: cWin != nil,
                codexHas: gWin != nil,
                geminiHas: mWin != nil,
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

    private var expandedCard: some View {
        let cWin = store.primaryWindow(for: "claude")
        let gWin = store.primaryWindow(for: "codex")
        let mWin = store.primaryWindow(for: "gemini")
        let nowMs = store.now.timeIntervalSince1970 * 1000.0

        return ZStack {
            VisualEffectGlass(material: .hudWindow, cornerRadius: 18)
            RoundedRectangle(cornerRadius: 18)
                .fill(Color(red: 0.09, green: 0.11, blue: 0.16).opacity(0.80))
            RoundedRectangle(cornerRadius: 18)
                .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)

            VStack(spacing: 9) {
                // Draggable Header (double-click to collapse)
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

                    Button(action: { store.barModeLeft.toggle() }) {
                        Text(store.barModeLeft ? "Left ⇄" : "Used ⇄")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.11))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)

                    Button(action: { store.isPinned.toggle() }) {
                        Image(systemName: store.isPinned ? "pin.fill" : "pin")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(store.isPinned ? Color(red: 0.35, green: 0.68, blue: 1.0) : .white.opacity(0.65))
                            .padding(5)
                            .background(Color.white.opacity(store.isPinned ? 0.18 : 0.10))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .help(store.isPinned ? "Pinned (won't auto-collapse)" : "Pin open")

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
                    .help("Collapse back to floating ring (Esc)")
                }

                // Hero 3-ring + quick legend
                HStack(spacing: 12) {
                    ConcentricRingsView(
                        claudePct: store.displayPct(for: cWin),
                        codexPct: store.displayPct(for: gWin),
                        geminiPct: store.displayPct(for: mWin),
                        claudeHas: cWin != nil,
                        codexHas: gWin != nil,
                        geminiHas: mWin != nil,
                        size: 74
                    )

                    VStack(alignment: .leading, spacing: 6) {
                        heroRow("Claude", win: cWin, color: Color(red: 0.96, green: 0.62, blue: 0.07))
                        heroRow("GPT", win: gWin, color: Color(red: 0.06, green: 0.73, blue: 0.51))
                        heroRow("Gemini", win: mWin, color: Color(red: 0.65, green: 0.55, blue: 0.98))
                    }
                    Spacer(minLength: 0)
                }
                .padding(10)
                .background(Color.white.opacity(0.05))
                .cornerRadius(12)

                // Detailed rows per provider (dynamically fills resized height)
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 7) {
                        ForEach(store.providers.filter { !$0.windows.isEmpty || !$0.notInstalled }) { p in
                            providerMiniCard(p, nowMs: nowMs)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Footer: Orb size selector (S/M/L) + Hide + Quit
                HStack(spacing: 6) {
                    HStack(spacing: 2) {
                        ForEach(OrbSize.allCases, id: \.self) { sz in
                            Button(action: { store.orbSize = sz }) {
                                Text(sz.rawValue)
                                    .font(.system(size: 10, weight: store.orbSize == sz ? .bold : .medium))
                                    .foregroundColor(store.orbSize == sz ? .white : .white.opacity(0.55))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2.5)
                                    .background(store.orbSize == sz ? Color.white.opacity(0.20) : Color.clear)
                                    .cornerRadius(4)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(2)
                    .background(Color.white.opacity(0.07))
                    .cornerRadius(6)
                    .help("Floating ring orb size")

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
                }
            }
            .padding(12)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .shadow(color: .black.opacity(0.45), radius: 16, x: 0, y: 7)
        .padding(8)
    }

    private func heroRow(_ label: String, win: WindowMetric?, color: Color) -> some View {
        let pct = store.displayPct(for: win)
        let wTag = win.map { $0.name == "weekly" ? "W" : $0.name } ?? ""
        let reset = win?.resetsAt.map { UsageFmt.at($0, now: store.now) } ?? ""
        return HStack(spacing: 5) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(label)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(.white)
            if !wTag.isEmpty {
                Text("(\(wTag))")
                    .font(.system(size: 10))
                    .foregroundColor(.white.opacity(0.5))
            }
            Spacer(minLength: 4)
            Text(win != nil ? "\(Int(round(pct)))%" : "–")
                .font(.system(size: 12, weight: .bold, design: .rounded))
                .foregroundColor(win != nil ? color : .white.opacity(0.4))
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
                                    .fill(w.used >= 90 ? Color.red : w.used >= 70 ? Color.orange : p.accent)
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
}

// MARK: - Draggable Floating NSPanel (First-Click Works + Drag + Native Resize)

final class DraggableHostingView<Content: View>: NSHostingView<Content> {
    var onClick: (() -> Void)?
    var onDragFinished: ((NSPoint) -> Void)?
    var dragEnabled: () -> Bool = { true }

    private var downLocation: NSPoint?
    private var initialOrigin: NSPoint?
    private var didDrag = false

    // 중요: nonactivatingPanel 안의 SwiftUI 버튼이 첫 클릭에 바로 동작하도록 허용
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if !dragEnabled() {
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
        if !dragEnabled() {
            super.mouseUp(with: event)
            return
        }
        if didDrag {
            if let orig = window?.frame.origin { onDragFinished?(orig) }
        } else {
            onClick?()
        }
        downLocation = nil
        initialOrigin = nil
        didDrag = false
    }
}

final class FloatingPanel: NSPanel {
    var onEscape: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { // ESC
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }
}

// MARK: - AppDelegate (Floating Panel + Menu Bar + Outside Click Monitor)

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let store = UsageStore()
    private var panel: FloatingPanel!
    private var statusItem: NSStatusItem!
    private var widgetVisible = true
    private var outsideClickMonitor: Any?
    private var localKeyMonitor: Any?
    private var isProgrammaticResize = false

    private var compactSize: NSSize { store.orbSize.windowSize }

    private var savedExpandedSize: NSSize {
        let w = UserDefaults.standard.double(forKey: "qr.expW")
        let h = UserDefaults.standard.double(forKey: "qr.expH")
        return NSSize(
            width: w >= 280 && w <= 560 ? w : 312,
            height: h >= 300 && h <= 720 ? h : 404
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
        store.onOrbSizeChanged = { [weak self] _ in
            guard let self else { return }
            if !self.store.isExpanded {
                self.applyCompactSizeKeepingAnchor()
            }
            self.rebuildMenu()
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
        panel.level = .floating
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
            onHeaderDragged: { [weak self] in self?.saveAnchorFromCurrentFrame() }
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

    // 사용자가 확장 카드 테두리를 드래그해 크기 조절하면 기억한다.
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
            panel.minSize = NSSize(width: 280, height: 300)
            panel.maxSize = NSSize(width: 560, height: 720)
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

        for id in ["claude", "codex", "gemini"] {
            if let p = store.providers.first(where: { $0.id == id }) {
                let win = store.primaryWindow(for: id)
                let pctStr = win.map { "\(Int(round(store.displayPct(for: $0))))%" } ?? "–"
                let resetStr = win?.resetsAt.map { " (\(UsageFmt.at($0, now: store.now)))" } ?? ""
                let wTag = win.map { $0.name == "weekly" ? "W" : $0.name } ?? ""
                let line = "\(p.shortName)\(wTag.isEmpty ? "" : "(\(wTag))"):  \(pctStr)\(resetStr)"
                let item = NSMenuItem(title: line, action: #selector(menuExpandWidget), keyEquivalent: "")
                item.target = self
                menu.addItem(item)
            }
        }

        menu.addItem(.separator())

        let toggleItem = NSMenuItem(title: widgetVisible ? "Hide Floating Rings" : "Show Floating Rings", action: #selector(menuToggleWidget), keyEquivalent: "")
        toggleItem.target = self
        menu.addItem(toggleItem)

        let collapseItem = NSMenuItem(title: store.isExpanded ? "Collapse to Ring Orb" : "Expand Details Card", action: #selector(menuToggleExpand), keyEquivalent: "")
        collapseItem.target = self
        menu.addItem(collapseItem)

        // Orb Size Submenu
        let sizeMenu = NSMenu()
        for sz in OrbSize.allCases {
            let label = sz == .small ? "Small (62px)" : sz == .medium ? "Medium (82px)" : "Large (108px)"
            let si = NSMenuItem(title: label, action: #selector(menuSetOrbSize(_:)), keyEquivalent: "")
            si.target = self
            si.representedObject = sz.rawValue
            si.state = store.orbSize == sz ? .on : .off
            sizeMenu.addItem(si)
        }
        let sizeParent = NSMenuItem(title: "Ring Orb Size", action: nil, keyEquivalent: "")
        sizeParent.submenu = sizeMenu
        menu.addItem(sizeParent)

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

    @objc private func menuExpandWidget() {
        setWidgetVisible(true)
        store.setExpanded(true, force: true)
    }

    @objc private func menuToggleExpand() {
        if !widgetVisible { setWidgetVisible(true) }
        store.setExpanded(!store.isExpanded, force: true)
        rebuildMenu()
    }

    @objc private func menuToggleWidget() {
        setWidgetVisible(!widgetVisible)
    }

    @objc private func menuSetOrbSize(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let sz = OrbSize(rawValue: raw) {
            store.orbSize = sz
        }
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
