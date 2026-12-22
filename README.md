# QuotaRings - AI Usage Bar

Track your **Claude Code**, **Codex (GPT)**, and **Antigravity (Gemini & 3P)** rate limits directly in the VS Code status bar and Activity Bar — with custom rounded pill gauges, agent icons, and switchable profiles.

> **Zero dependencies · Zero telemetry · Reads no login tokens or browser cookies.**
> Pure JavaScript using only each official CLI and Claude Code's status-line hook.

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
- **Switchable Profiles**: 14 built-in presets (Default, Donut Rings, Icon Compact, Remaining Bars, Used Bars, Text Countdown, Numbers Only, etc.) plus unlimited custom profiles saved in User Settings, switchable from the sidebar or Command Palette (`AI Usage: Switch Status Bar Profile`).
- **Claude Usage Out of the Box**: Reads Claude usage through the official `claude` CLI every 5 minutes, with no setup and no model tokens spent.
- **1-Click Claude Code Hook Setup (optional, instant updates)**: Automatically installs a version-stable hook in your persistent user data folder (`~/.local/share/ai-usage-bar/hook/`, or `%LOCALAPPDATA%\ai-usage-bar\hook\` on Windows; older `~/.cache` installs are migrated automatically) and safely connects `~/.claude/settings.json` (with automatic backup if a custom `statusLine` already exists).
- **Multi-Window & Quiet by Design**: All VS Code windows (and the desktop app) share `~/.cache/ai-usage-bar/*.json`. Before polling a CLI, a window takes a short-lived per-source lock file (`codex.lock` / `agy.lock` / `claude.lock`, created atomically and reclaimed after 45 s if its owner died) and records a `checkedAt` claim, so normally only one process polls each CLI per refresh interval; the others skip that cycle and read the shared result. Writes are atomic, and a slow failure never overwrites a newer successful reading. (A manual *Refresh* may still query again.) Providers omitted from your status bar templates are not polled, and missing optional CLIs appear calmly as *Not installed*.
- **Bilingual**: Automatically adapts to English or Korean (`vscode.env.language`).

## Data Sources

| Provider | Source | Update Timing |
|:--|:--|:--|
| **Claude** (default) | Official `claude` CLI: `claude -p '/usage' --output-format json --no-session-persistence` | Every `aiUsage.claudeRefreshSeconds` (5 min) |
| **Claude** (optional) | Claude Code `statusLine` hook (`claude-statusline.js`) | Every terminal `claude` response |
| **Codex (GPT)** | `codex app-server` (`account/rateLimits/read`) | Every `aiUsage.refreshSeconds` |
| **Antigravity (Gemini / 3P)** | `agy --log-file <null> usage --json` | Every `aiUsage.refreshSeconds` |

### How Claude usage is collected
Claude usage comes from two sources, and for each window the newer reading is shown:

1. **CLI auto-poll (default, no setup)**: runs the official `claude` CLI's `/usage` command every 5 minutes. It spends **0 model tokens**, and this extension never reads your login tokens or cookies. You only need Claude Code installed and signed in. If an older CLI would treat `/usage` as a normal prompt, this is detected and automatic checks stop until you update Claude Code. After a rate limit (429) they pause for 15 minutes. Turn auto-poll off with `aiUsage.claudeCliPoll`.
2. **`statusLine` hook (optional, instant)**: updates right after each response. Open the **AI Usage Bar** icon in the Activity Bar and click **Connect Claude Hook** (or run `AI Usage: Connect Claude Code StatusLine Hook` from the Command Palette).

> **Note:** Claude Code only triggers `statusLine` hooks from the **terminal `claude` CLI** (not from the VS Code Claude Code sidebar GUI), and an already-open `claude` terminal session needs to be restarted once after connecting the hook.

> **Remote (SSH / WSL / containers):** The extension runs on your local machine, so it uses the CLIs, sign-ins and Claude hook on that machine. A `claude` installed only on the remote side is not polled, and a hook running there does not reach the local cache. Install and sign in to the CLI locally to see usage.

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
- `aiUsage.claudeCliPoll`: Read Claude usage through the `claude` CLI automatically (default `true`). When off, only the hook or a manual refresh updates it
- `aiUsage.claudeRefreshSeconds`: Interval for the Claude CLI check in seconds (default `300`, minimum `120`; short intervals can trigger rate limits)
- `aiUsage.codexPath` / `aiUsage.agyPath` / `aiUsage.claudePath`: Optional manual CLI paths

## Cross-Platform Floating Desktop Widget (macOS · Windows · Linux)

Want the concentric 3-ring widget or mini status bar floating in the bottom-right corner of your screen even when VS Code is closed? Download the prebuilt app for **macOS (`.dmg`)**, **Windows (portable `.zip`, no installer)**, or **Linux (`.AppImage` / `.deb`)** from [GitHub Releases](https://github.com/ysh-note/ai-usage-bar/releases).

- Built with **Tauri v2** (`desktop-tauri/`) — ~5–8 MB native binary. Claude, Codex and Antigravity usage is polled directly from Rust, so the app itself **does not need Node.js**; it shares `~/.cache/ai-usage-bar/*.json` (and the same lock files) with the VS Code extension
- Always-on-top frosted-glass **3-Ring Orb** or **Mini Bar** in the bottom-right corner — freely draggable; **remembers its position** (restored onto a visible screen if your monitor layout changed) and the expanded card size. On Linux Wayland the compositor controls window placement, so position may not be restored there
- Click to expand into a resizable card with **Details** and **Customize** tabs (ring slot agent/window/color picker, `S/M/L` size, opacity, presets, warn/danger thresholds, **Claude CLI Auto-Poll (5m)** switch, pin open)
- **1-click Claude Code hook setup** from the Claude card in **Details** (same safe install and `settings.json` backup as the VS Code extension; no extension required). The hook is optional: Claude usage is already read through the `claude` CLI every 5 minutes. The hook itself is a small script that **Claude Code runs with Node.js**, so only the hook requires Node.js to be installed
- **English / Korean UI** (auto-detected, or pick a language in Customize)
- System tray / Menu Bar icon with quick toggle & position reset (on Linux desktops without a reliable tray, *Hide* is disabled so the widget can't get lost)

**Native macOS SwiftUI build** (`desktop/`, `npm run build-desktop`, ~2 MB, macOS 13+): an even lighter alternative for macOS only. Unlike the Tauri app it **requires Node.js** — it refreshes usage and installs the Claude hook by running bundled helper scripts with `node` (found via Homebrew, Volta, nvm, fnm or your login shell).

> **macOS note (unsigned open-source build)**: On first launch after downloading from GitHub Releases, run `xattr -cr /Applications/QuotaRings.app`.

## Development & Publishing

```sh
npm test              # Run unit & extension tests
npm run build-font    # Rebuild assets/usage-bars.ttf & icons
npm run build-icon    # Rebuild assets/icon.png
npm run package       # Build ai-usage-bar.vsix with only node + zip (metadata read from package.json)
npm run install-ext   # Install locally into VS Code
```

Release builds run in GitHub Actions (`.github/workflows/release.yml`): every push and pull request runs the JS tests and Rust tests on macOS, Windows and Linux and compiles the SwiftUI app; a `v*` tag (which must match `package.json`'s version) additionally builds the VSIX with a pinned `@vscode/vsce` and the Tauri installers, verifies every asset exists, and only then publishes the GitHub Release.

To publish to VS Code Marketplace or Open VSX:
1. Set your `publisher` ID and `repository` URL in `package.json`.
2. Run `npx @vscode/vsce publish` (VS Code Marketplace) and/or `npx ovsx publish` (Open VSX for Cursor / Antigravity IDE).

---

*Unofficial community extension. Not affiliated with Anthropic, OpenAI, or Google.*
