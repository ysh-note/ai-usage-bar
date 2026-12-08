# Changelog

## 1.1.0

- **Status Bar Donut Rings (`ring` / `leftRing`)**: Added 21-step COLR circular donut ring glyphs (`$(aiusage-ring-0)` – `$(aiusage-ring-100)`) to the bundled icon font, taking 1/3 the horizontal space of pill bars.
- **Concentric 3-Ring Live Hero Widget**: Added a real-time 3-ring Activity Bar hero graphic (Claude · GPT · Gemini) matching the QuotaRings app icon, complete with live legend and reset countdowns.
- **Donut Rings Tooltip Mode (`aiUsage.tooltip: "rings"`)**: Added a compact multi-provider concentric dual-ring SVG tooltip showing `5h` and `weekly` windows side by side.
- **New Ring Profiles & Structured Editor Support**: Added `QuotaRings (Icon + Ring + Reset)` and `QuotaRings Compact (Icon + Ring)` presets plus `Left Ring` / `Used Ring` options in the structured item editor.

## 1.0.0

- **Activity Bar Panel**: Dedicated sidebar with **Details** view (usage meters, remaining %, reset countdown & timestamps, plan/group badges, per-provider refresh) and **Status Bar Editor** (live preview, item ordering, color picker & swatches, 1-click token & icon insertion).
- **Profiles System**: 12 built-in presets (used bars, remaining bars, icon-only compact layouts, weekly/5h views) plus unlimited custom profiles (save, overwrite, rename, delete) and Command Palette quick switcher.
- **Custom Icon Font**: 0–100% colored rounded pill bars (`pill` / `leftPill`) and monochrome vector glyphs for Claude, GPT (Codex), Gemini, and Antigravity 3P (`$(aiusage-claude)`, `$(aiusage-codex)`, `$(aiusage-gemini)`, `$(aiusage-agy3p)`).
- **Remaining vs. Used Mode**: Support for `{provider.window.leftPill}` / `{provider.window.leftBar}`, 1-click bar inversion, and `aiUsage.barMode` (`used` / `left`) across tooltips and the Details panel.
- **1-Click Claude Code Hook Setup**: Installs a stable statusLine hook in `~/.cache/ai-usage-bar/hook/` that survives extension updates, with safe backup of existing `~/.claude/settings.json`.
- **Cross-Platform & Bilingual**: Automatic English / Korean localization (`vscode.env.language`), Windows/macOS/Linux CLI lookup, and soft "Not installed" status for optional CLIs.
