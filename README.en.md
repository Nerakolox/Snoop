# Snoop

[中文](README.md) | English · [Download](https://github.com/Nerakolox/Snoop/releases) · [Project docs](docs/README.md) · [Roadmap](ROADMAP.md)

[![Release](https://img.shields.io/github/v/release/Nerakolox/Snoop)](https://github.com/Nerakolox/Snoop/releases)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Snoop is a local-first desktop activity tracker.** It tracks time in foreground apps, key counts and mouse activity in the background. Retrace a day on the timeline, explore a keyboard heatmap by app, or turn a year of activity into a journal. A cat in the sidebar adds the occasional wisecrack.

Activity records and reports live on your computer. **AI is off by default.** All statistics, reports and the annual journal work without an AI provider.

| Overview | Timeline | Input |
| --- | --- | --- |
| ![Overview and app rankings](docs/images/overview.png) | ![Timeline with a row per app](docs/images/timeline.png) | ![2D keyboard heatmap](docs/images/heatmap.png) |

These screenshots show an earlier version. The current interface differs.

## Install and get started

Download the installer for your platform from [GitHub Releases](https://github.com/Nerakolox/Snoop/releases). The release workflow produces two builds.

| Platform | Installer | First steps |
| --- | --- | --- |
| Windows 10/11 x64 | `Snoop_<version>_x64-setup.exe` | Run the installer and approve the administrator prompt |
| macOS on Apple Silicon | `Snoop_<version>_aarch64.dmg` | Drag Snoop into Applications and grant Accessibility access under System Settings → Privacy & Security for keyboard and mouse tracking |

The installers ship without publisher signatures. If you see a system warning, verify the download source and compare the installer with `checksums.txt` from the same release. There are currently no Intel Mac or Linux release builds.

- **Closing the window** sends Snoop to the tray by default, where it keeps tracking. Choose Quit from the tray menu to stop it, or change the close action under Settings → General.
- **Pause tracking** under Settings → Collection, or add individual apps to the ignore list. Global counts for unmapped keys are separate and may still increase in both cases.
- **Updates** download in the background on Windows. Snoop verifies the installer before you restart to install. On macOS, follow the prompt to download and replace the app manually.

## Explore your activity

| Page | What you can do |
| --- | --- |
| Overview (概览) | Review foreground time, app rankings, category shares and activity patterns by day, week or month |
| Timeline (时间线) | Zoom and pan across a row for each app. Collapse or expand gaps in recording |
| Input (输入) | View the keyboard heatmap, top keys and mouse statistics. Choose 2D or 3D and an 87-key or 104-key layout in Settings, or import custom KLE JSON |
| Patterns (规律) | Compare weeks or months, check the keyboard-to-mouse ratio and explore a weekday-by-hour heatmap |
| Reports (报告) | Browse, regenerate or export daily, weekly and monthly reports as images. Open your annual journal under Year |
| Settings (设置) | Manage app categories, appearance, startup, data and optional AI features |

**Why do foreground time and active time differ?** Reading a document counts toward foreground time even when you sit still. Reports count an interval as active if it includes a key press, mouse click or scroll. Moving the mouse alone adds distance without adding active time. Category shares in Overview use active time too.

### Annual journal

Open Reports → Year (报告 → 年) to see the cover. **The journal is only created when you confirm.** It includes activity up to confirmation or the end of the selected year, whichever comes first. With fewer than 14 active days, you get a short note. Each year can be sealed only once. Later activity cannot be added. To include the entire year, wait until it ends before confirming.

A full journal lets you export postcards and a year-in-review image. The image shows an activity calendar by default. Selecting Top Apps reveals app names and icons, so review the preview before sharing.

## Privacy and data

**What stays on disk?** Snoop saves foreground app names, identifiers and input counts in SQLite. Each interval lasts up to five seconds and can end sooner when you switch apps. The heatmap uses counts per key. The activity database stores no ordered keystroke log or typed text. Routine tracking does not read the clipboard, capture screenshots or use the microphone or camera. In developer mode, the keyboard mapping test displays recent key events live.

**When does Snoop go online?** Snoop checks for updates, fetches release notes and downloads Windows updates. These requests do not include activity records. There is no cloud or phone sync.

**What can AI receive?** Enable AI in Settings, then configure a provider under AI → Service (服务). AI features can send selected activity data to that provider. Choose a data limit and individual features under AI → Privacy (隐私). Inspect request bodies and delivery status under AI → Records (记录).

- T0 uses local templates. T1 allows statistics with app aliases. T2 allows real app names. AI classification also sends category names and descriptions. A separate permission for window titles is off by default.
- Features that require a higher level skip the AI request. For example, editing the annual journal with AI requires T2. Otherwise, Snoop uses local copy. The manual connection test contacts your provider separately.

**Where are the files?** Release builds keep `snoop.db`, configuration files and cached icons in these directories.

- Windows — `%APPDATA%\org.feedra.snoop\`
- macOS — `~/Library/Application Support/org.feedra.snoop/`

The JSON export in Settings contains app identifiers and selected activity fields. It cannot restore the full database. Clear Data removes activity intervals, per-key counts and heartbeats. **Generated reports, categories and AI audit logs remain.** Unmapped key counts and AI logs have separate controls. See [Collection and storage](src-tauri/README_IMPLEMENTATION.md) for details in Chinese.

## Build from source

Use Node.js 22.12+ (CI uses the 22 series) and stable Rust. On Windows, install Visual Studio Build Tools with Desktop development with C++. On macOS, install Xcode Command Line Tools.

Run these commands from the repository root.

```bash
npm ci
npm run dev
```

`npm run dev` loads the development configuration with a separate `org.feedra.snoop.dev` data directory. The frontend uses React 19, TypeScript and Vite. The desktop app uses Tauri 2, Rust and SQLite.

| Command | Purpose |
| --- | --- |
| `npm run build` | Check TypeScript and build the frontend into `dist/` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | Run Rust library tests after building the frontend |
| `npm run tauri build` | Package the desktop app locally |

The [documentation index](docs/README.md) and [release guide](docs/打包与发布.md) are in Chinese.

## Feedback and license

[Open an issue](https://github.com/Nerakolox/Snoop/issues) or [join the QQ group](https://qm.qq.com/q/PmKmgf3aQC). Redact app paths, request bodies and personal activity before posting.

Code is licensed under [MIT](LICENSE), © 2026 [Duskbit](https://duskbit.dev). The Snoop brand, cat artwork and character voice belong to this project. Please avoid using them in similar products.
