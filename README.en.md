<h1 align="center">
  <img src="src/assets/snoop-icon.png" width="72" height="72" alt=""><br>
  Snoop
</h1>

<p align="center">
  <strong>A local-first desktop activity tracker</strong><br>
  Track app time, key counts and mouse activity. Retrace a day on the timeline or turn a year into a journal.
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><img src="https://img.shields.io/github/v/release/Nerakolox/Snoop?color=6c63d6" alt="Latest release"></a>
  <a href="https://github.com/Nerakolox/Snoop/releases"><img src="https://img.shields.io/github/downloads/Nerakolox/Snoop/total?color=13866f" alt="Release asset downloads"></a>
  <a href="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml"><img src="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml/badge.svg?branch=main" alt="Installer build status"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-56637c" alt="Windows &amp; macOS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nerakolox/Snoop?color=51637d" alt="License"></a>
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><strong>Download Snoop</strong></a> ·
  <a href="README.md">中文</a> ·
  <a href="#privacy-and-data">Privacy</a> ·
  <a href="docs/README.md">Docs (中文)</a> ·
  <a href="https://github.com/Nerakolox/Snoop/issues">Issues</a>
</p>

> [!IMPORTANT]
> **UI redesign in progress**
>
> The screenshots show the development build with sample data. The released app may look different or use earlier menu names.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.webp">
    <img src="docs/images/overview.webp" width="100%" alt="Snoop overview comparing foreground and active time by hour, with input totals, top apps and a category breakdown.">
  </picture>
</p>

**Why does 9 h 54 min of foreground time show only 4 h 45 min of active input?** Your browser stays in the foreground as you read an article, even when your hands are still. Only intervals with a key press, click or scroll count as active. Moving the mouse alone adds distance without increasing active time.

**AI is off by default.** Statistics, app categories, reports and the annual journal all work locally. Even the cat in the sidebar has its own lines. Click for another one.

## Install

Choose an installer under **Assets** on [GitHub Releases](https://github.com/Nerakolox/Snoop/releases/latest). Installers ship without publisher signatures. Verify the source and compare the SHA-256 hash with `checksums.txt` from the same release.

- **Windows 10/11 x64** — Run the installer ending in `_x64-setup.exe` and approve the administrator prompt.
- **macOS (Apple Silicon)** — Open the file ending in `_aarch64.dmg` and drag Snoop to Applications. Launch Snoop and click **Grant access**. Drag Snoop from the floating panel into Input Monitoring and turn it on. If access stopped working after an update, remove the old entry with **−** first. If the list does not accept drops, use **+** or select Snoop from the list.

**Snoop follows your system language by default.** It supports Simplified Chinese, English, Japanese, and Korean. Chinese locales use Simplified Chinese. Unsupported languages default to English. Choose a language under Settings → General → Appearance → Language (设置 → 通用 → 外观 → 界面语言). Snoop remembers your choice.

**Closing the window keeps tracking active.** By default, Snoop minimizes to the tray. Select Quit (退出) from the tray menu to stop it, or change the close action under Settings → General (设置 → 通用).

**To pause or exclude an app**, open Settings → Tracking & data (设置 → 采集与数据). Turn off activity collection or edit the ignore list. Earlier releases call this section 采集. The same filters apply to unmapped keys. Multiple devices contribute to one total. Programmable buttons count according to the mouse or keyboard events the system reports.

## From a day to a year

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-dark.webp">
        <img src="docs/images/timeline.webp" alt="One row per app, with colored blocks for sessions and input intensity">
      </picture>
      <br><strong>Timeline · 时间线</strong><br>
      Click an hourly bar in Overview to jump to that hour. Zoom in to see when you switched apps.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/heatmap-dark.webp">
        <img src="docs/images/heatmap.webp" alt="An 87-key 3D heatmap, ranked keys and mouse button counts">
      </picture>
      <br><strong>Input · 输入</strong><br>
      Filter by app and click a key to see its count and hourly distribution. Switch between 2D and 3D, choose 87 or 104 keys, or import a KLE layout.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/patterns-dark.webp">
        <img src="docs/images/patterns.webp" alt="Weekday and hour heatmap with daily totals for this week and last week">
      </picture>
      <br><strong>Patterns · 规律</strong><br>
      Compare consecutive weeks or months. Click a populated cell in the heatmap to revisit that time on the timeline.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/annual.webp" alt="Annual journal cover with a reminder about sealing the year">
      <br><strong>Reports · 报告</strong><br>
      Search daily, weekly and monthly issues by date or title, read them full screen or export a PNG. Open Year (年) for the annual journal and shareable postcards.
    </td>
  </tr>
</table>

**You can seal a year only once.** You can preview the cover without sealing. Once you confirm, the journal includes records up to that moment or the end of the selected year, whichever comes first. Later activity cannot be added. Fewer than 14 active days produce a short note. To include the whole year, wait until it ends before confirming. [Generation and sharing guide (中文)](docs/报告与年度手账.md)

## Privacy and data

**Does Snoop save what I type?** Snoop groups activity into intervals of up to five seconds. For each interval it saves the foreground app name and identifier, per-key counts and mouse statistics in a local SQLite database. The activity database contains no typed text or ordered keystroke log. Tracking does not capture screenshots, read the clipboard or use the microphone or camera. The keyboard mapping test in developer mode displays recent key events live.

**When does it connect to the internet?** Snoop checks for updates and fetches release notes. These requests contain no activity records. On Windows, Snoop downloads and verifies updates automatically. On macOS, Snoop prompts you to download and replace the app manually. There is no cloud sync.

<details>
<summary><strong>What can an AI provider receive?</strong></summary>

Enable AI under Settings → General (设置 → 通用). Choose a provider and features under AI → Service & features. Set a data limit under Privacy limits and inspect request bodies and delivery status under Request log.

- **T0** uses local templates. A manual connection test still contacts the provider.
- **T1** allows statistics with aliases in place of app names.
- **T2** allows real app names. AI classification also sends category names and descriptions. Window titles require separate permission, off by default.

Snoop skips requests above your chosen limit. For example, AI editing of the annual journal requires T2. At lower levels, the journal uses local text.

</details>

<details>
<summary><strong>Where is the database? What do export and deletion cover?</strong></summary>

Find the path in Settings → Tracking & data → Local data (采集与数据 → 本地数据). Release builds use these locations by default.

- Windows — `%APPDATA%\org.feedra.snoop\snoop.db`
- macOS — `~/Library/Application Support/org.feedra.snoop/snoop.db`

The JSON export contains app identifiers and selected activity fields. It cannot restore the entire database. On Windows an identifier may include a full executable path. Review the file before sharing.

Clear Data removes activity intervals, key counts within those intervals and heartbeats. **Reports, categories and AI audit logs remain.** Clear unmapped key counts under Settings → Keyboard layout and audit logs under AI → Request log. See [Collection and storage (中文)](src-tauri/README_IMPLEMENTATION.md).

</details>

## Build from source

[![Continuous integration on main](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml)

Install Node.js 22.12+ and stable Rust. Windows requires the Desktop development with C++ workload in Visual Studio Build Tools. On macOS, install Xcode Command Line Tools. Run these commands from the repository root.

```bash
npm ci
npm run dev
```

`npm run dev` loads the Tauri development configuration and keeps its database in a separate `org.feedra.snoop.dev` directory. The frontend uses React, TypeScript and Vite. The desktop app uses Tauri 2, Rust and SQLite.

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
```

Build the frontend before running the Rust tests. To package the desktop app locally, run `npm run tauri build`. The [developer docs](docs/README.md) and [release guide](docs/打包与发布.md) are in Chinese.

## Feedback and license

[Open an issue](https://github.com/Nerakolox/Snoop/issues) or [join the QQ group](https://qm.qq.com/q/PmKmgf3aQC). Include your OS, Snoop version and steps to reproduce. Redact paths, activity records and request bodies.

Code is licensed under [MIT](LICENSE), © 2026 [Duskbit](https://duskbit.dev). The Snoop brand, cat artwork and character voice belong to this project. Please avoid using them in similar products.
