# Changelog

## Unreleased

- **Claude usage without the hook**: Claude usage is now read by running the official `claude` CLI (`claude -p '/usage' --output-format json --no-session-persistence`) every 5 minutes, in the VS Code extension and both desktop apps. It spends no model tokens and reads no login tokens or cookies. The `statusLine` hook is now optional and adds instant updates after each terminal response; for each window, the newer reading wins.
- **Safeguards**: A `claude` version that would treat `/usage` as a normal prompt is detected and not run automatically again until the CLI changes. Automatic checks pause for 15 minutes after a rate limit (429). Both cases have their own message in English and Korean.
- **New settings**: `aiUsage.claudePath`, `aiUsage.claudeCliPoll` (default on) and `aiUsage.claudeRefreshSeconds` (default 300, minimum 120). The desktop apps have a **Claude CLI Auto-Poll (5m)** switch in **Customize**.
- **Narrow layouts**: The mini bar window is now wide enough for three slots at 100%, with smaller text at size `S`. In narrow cards, long names are shortened and plan badges and reset times move to a second line instead of overlapping.
- **Claude hook**: `CLAUDE_CONFIG_DIR` is respected. A hook with missing files, or whose `node` can no longer be found, shows as outdated, and a newer hook installed by another app is never downgraded. The macOS app now replaces only the exact `statusLine` command you approved and asks again if it changed in the meantime.
- **Desktop apps**: The macOS app refreshes only the sources that are due, reports a failed refresh helper, and respects `AI_USAGE_CACHE_DIR` / `AI_USAGE_HOME`. The Tauri app's expanded card can no longer be resized below 280×320.

## 1.1.2

- **Windows portable release**: Replaced the Windows NSIS/MSI installers with a single-file portable archive (`QuotaRings_1.1.2_x64-portable.zip` containing `QuotaRings.exe`, no installation needed).
- **Claude Code UX hint**: Clarified under **Hook OK** / waiting states across the VS Code panel, tooltips, Tauri & SwiftUI desktop apps, and README that `statusLine` hooks are triggered by the terminal `claude` CLI (not the VS Code Claude sidebar GUI).
- **Automated marketplace publishing & cleaner releases**: Added automated Open VSX / VS Code Marketplace publishing to `.github/workflows/release.yml` (runs after GitHub Release publication when `OVSX_PAT` / `VSCE_PAT` secrets are set) and excluded helper `linuxdeploy*` AppImages from bundle collection.

## 1.1.1

- **Security**: `aiUsage.codexPath` / `aiUsage.agyPath` are now machine-scoped, read only from User settings, validated, and disabled in untrusted workspaces. CLIs are never launched through an unquoted shell; Windows `.cmd`/`.bat` shims run via `cmd.exe /d /s /c` with fully escaped arguments.
- **Security**: Tooltip links are limited to the extension's own commands and all external text (CLI errors, profile names) is Markdown-escaped.
- **Claude hook**: Installed to a persistent data folder (`~/.local/share/ai-usage-bar/hook`, `%LOCALAPPDATA%\ai-usage-bar\hook`) with a version marker; old `~/.cache` installs migrate automatically. Only our exact hook path counts as connected, outdated/missing hooks show **Update Hook**, `settings.json` symlinks and permissions are preserved, and backups are written `0600`.
- **Reliability**: Cross-process lock files and unique atomic writes prevent multiple VS Code windows or Claude sessions from racing; a late failure never overwrites a newer successful snapshot.
- **Accuracy**: Windows whose reset time has passed are shown as *waiting for a fresh reading* instead of a synthetic 100% left; empty "left" bars show `–` instead of looking exhausted. Errors are stored as codes and shown in your UI language.
- **Build & release**: CI runs the JS tests and Rust tests on macOS, Windows and Linux and compiles the SwiftUI app on every push and pull request. Tagged releases use least-privilege permissions, SHA-pinned actions, a pinned Rust toolchain, `@vscode/vsce` and Tauri CLI, `--locked` Cargo builds, verify every installer exists, and publish the GitHub Release only after all assets are uploaded to a draft. `npm run package` reads all VSIX metadata from `package.json`; the Codex `clientInfo` version now follows `package.json` / `Cargo.toml` instead of a stale `1.0.0`.
- **Panel & profiles**: Switching profiles resets settings the profile doesn't define; save/apply results are confirmed by the extension; unsaved edits prompt before switching; open sections, Raw mode and focus survive background refreshes; better screen-reader labels.
- **Claude hook (Windows)**: The hook command now uses forward-slash paths, so Git Bash no longer strips backslashes from `C:\Users\…`. Commands written by earlier builds, and commands whose Node path no longer exists, show as outdated and are rewritten automatically. `settings.json` changes from the VS Code extension and the desktop app take turns through a lock file and re-check the file just before writing, and a statusLine is only replaced if it is the exact one you approved.
- **Reliability**: A slow refresh that started earlier can no longer overwrite a newer result from a refresh that started later, and successful refreshes keep unrecognised cache fields. Private files written by the desktop app are created with their final permissions. The macOS app skips individual malformed cache entries instead of dropping the whole provider.
- **Panel & tooltip**: Edits made while **Apply** is saving are no longer discarded. Tooltips no longer render theme icons, so `$(…)` in external text stays plain text.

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
