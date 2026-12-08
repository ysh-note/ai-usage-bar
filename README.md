# QuotaRings - AI Usage Bar

Track your **Claude Code**, **Codex (GPT)**, and **Antigravity (Gemini & 3P)** rate limits directly in the VS Code status bar and Activity Bar — with custom rounded pill gauges, agent icons, and switchable profiles.

> **Zero dependencies · Zero telemetry · Reads no login tokens or browser cookies.**
> Pure JavaScript using only each CLI's own local session or status-line hook.

[한국어 문서 (README.ko.md)](./README.ko.md)

![Status Bar Donut Rings](./docs/screenshots/statusbar-rings.png)

![Status Bar Pill Bars and Hover Tooltip](./docs/screenshots/statusbar-tooltip.jpg)

| Activity Bar — Details View | Activity Bar — Visual Status Bar Editor |
| :---: | :---: |
| <img src="./docs/screenshots/panel-details.jpg" alt="Details Panel" width="320" /> | <img src="./docs/screenshots/panel-editor.jpg" alt="Status Bar Editor" width="320" /> |

## Features

- **Custom Status Bar Pill Bars, Donut Rings & Agent Icons**: Built-in COLR TrueType icon font with 0–100% rounded progress bars (`pill` / `leftPill`), compact circular donut rings (`ring` / `leftRing`), and monochrome glyphs for each agent (`$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)`).
- **Activity Bar Panel**:
  - **Details View**: Live concentric 3-ring hero widget (Claude · GPT · Gemini), usage meters for every window (`5h`, `weekly`), remaining %, reset countdown & exact reset timestamp, plan/group badges, per-provider refresh, and 1-click **Used ⇄ Remaining** toggle.
  - **Visual Status Bar Editor**: Live status bar preview with real usage values, structured field-by-field item editor (Agent, Window, Icon, Label, Bar/Ring, Percent, Reset, Color) plus Raw mode, and 1-click **Invert Used ⇄ Left**.
- **Switchable Profiles**: 12 built-in presets (Remaining Bars, Icon Compact, 5h + Weekly, Text Countdown, etc.) plus unlimited custom profiles saved in User Settings, switchable from the sidebar or Command Palette (`AI Usage: Switch Status Bar Profile`).
- **1-Click Claude Code Hook Setup**: Automatically installs a version-stable hook under `~/.cache/ai-usage-bar/hook/` and safely connects `~/.claude/settings.json` (with automatic backup if a custom `statusLine` already exists).
- **Multi-Window & Quiet by Design**: Multiple VS Code windows share `~/.cache/ai-usage-bar/*.json` so polling never duplicates. Providers omitted from your status bar templates are not polled, and missing optional CLIs appear calmly as *Not installed*.
- **Bilingual**: Automatically adapts to English or Korean (`vscode.env.language`).

## Data Sources

| Provider | Source | Update Timing |
|:--|:--|:--|
| **Claude** | Claude Code `statusLine` hook (`claude-statusline.js`) | Every Claude Code response |
| **Codex (GPT)** | `codex app-server` (`account/rateLimits/read`) | Every `aiUsage.refreshSeconds` |
| **Antigravity (Gemini / 3P)** | `agy --log-file <null> usage --json` | Every `aiUsage.refreshSeconds` |

### Setting up Claude Code
Open the **AI Usage Bar** icon in the Activity Bar and click **Connect Claude Hook** (or run `AI Usage: Connect Claude Code StatusLine Hook` from the Command Palette). Usage will populate automatically after your next Claude Code response.

## Customizing the Status Bar

Use the **Status Bar** tab in the Activity Bar panel for live visual editing, or edit `aiUsage.items` in `settings.json`:

```jsonc
"aiUsage.items": [
  { "text": "$(aiusage-claude) Claude(Week) {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})", "color": "#d98e1f" },
  { "text": "$(aiusage-codex) GPT(5h) {codex.5h.leftPill} {codex.5h.left}%", "color": "#10b981" },
  { "text": "$(aiusage-gemini) Gemini(5h) {gemini.5h.leftPill} {gemini.5h.left}%", "color": "#a78bfa" }
]
```

### Template Tokens `{provider.window.field}`

| Part | Values |
|:--|:--|
| `provider` | `claude`, `codex`, `gemini`, `agy3p` |
| `window` | `5h`, `weekly` |
| `field` | `pill` (used bar), `leftPill` (remaining bar), `ring` (used donut ring), `leftRing` (remaining donut ring), `used` (used %), `left` (remaining %), `reset` (countdown, e.g. `2h 13m`), `resetAt` (clock time, e.g. `15:00` or `12/13 09:00`), `bar` (`▰▰▱▱▱`), `leftBar` (remaining text bar) |
| Agent icons | `$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)` |

## Key Settings

- `aiUsage.items`: Status bar cells (`string` or `{ text, color }`)
- `aiUsage.barMode`: `used` (0% → 100%) or `left` (100% → 0%) for tooltips and Details panel
- `aiUsage.tooltip`: `bars` (SVG bar chart), `rings` (concentric donut rings), or `table` (Markdown table)
- `aiUsage.warnAt` / `aiUsage.dangerAt` / `aiUsage.highlight`: Threshold highlighting (`background`, `text`, `off`)
- `aiUsage.clickAction`: `refresh`, `openPanel`, or `switchProfile`
- `aiUsage.alignment` / `aiUsage.priority` / `aiUsage.refreshSeconds`
- `aiUsage.codexPath` / `aiUsage.agyPath`: Optional manual CLI paths

## Cross-Platform Floating Desktop Widget (macOS · Windows · Linux)

Want the concentric 3-ring widget or mini status bar floating in the bottom-right corner of your screen even when VS Code is closed? Download the prebuilt installer for **macOS (`.dmg`)**, **Windows (`.exe` / `.msi`)**, or **Linux (`.AppImage` / `.deb`)** from [GitHub Releases](https://github.com/ysh-note/ai-usage-bar/releases).

- Built with **Tauri v2** (`desktop-tauri/`) — ~5–8 MB native binary, zero Node.js required, shares `~/.cache/ai-usage-bar/*.json` with the VS Code extension
- Always-on-top frosted-glass **3-Ring Orb** or **Mini Bar** floating in the bottom-right (freely draggable, remembers position & size)
- Click to expand into a resizable card with **Details** and **Customize** tabs (ring slot agent/window/color picker, `S/M/L` size, opacity, presets, warn/danger thresholds, pin open)
- Native system tray / Menu Bar icon with quick toggle & reset
- Also includes an ultra-lightweight native macOS SwiftUI build (`npm run build-desktop`, ~1.3 MB)

> **macOS note (unsigned open-source build)**: On first launch after downloading from GitHub Releases, run `xattr -cr /Applications/QuotaRings.app`.

## Development & Publishing

```sh
npm test              # Run unit & extension tests
npm run build-font    # Rebuild assets/usage-bars.ttf & icons
npm run build-icon    # Rebuild assets/icon.png
npm run package       # Build ai-usage-bar.vsix (zero external deps)
npm run install-ext   # Install locally into VS Code
```

To publish to VS Code Marketplace or Open VSX:
1. Set your `publisher` ID and `repository` URL in `package.json`.
2. Run `npx @vscode/vsce publish` (VS Code Marketplace) and/or `npx ovsx publish` (Open VSX for Cursor / Antigravity IDE).

---

*Unofficial community extension. Not affiliated with Anthropic, OpenAI, or Google.*
