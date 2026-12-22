<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/snoop-dark.webp">
    <img src="docs/images/snoop.webp" width="100%" alt="Snoop, a local-first desktop activity tracker. The cat sits beside the daily overview and a 3D keyboard heatmap.">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><img src="https://img.shields.io/github/v/release/Nerakolox/Snoop?color=6c63d6" alt="Latest release"></a>
  <a href="https://github.com/Nerakolox/Snoop/releases"><img src="https://img.shields.io/github/downloads/Nerakolox/Snoop/total?color=13866f" alt="Release asset downloads"></a>
  <a href="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml"><img src="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml/badge.svg?branch=main" alt="Installer build status"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-56637c" alt="Windows &amp; macOS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nerakolox/Snoop?color=51637d" alt="License"></a>
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><strong>Download Snoop</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#privacy-and-data">Privacy</a> ·
  <a href="README.md">中文</a>
</p>

**Snoop is a local-first desktop activity tracker.** It runs in the background and counts how long you spend in each app, how often you press each key and how far your mouse travels. Retrace an afternoon on the timeline, compare two weeks of activity or turn a year of records into a journal.

**Snoop encrypts activity records on your device.** It counts how often you press each key without saving what you type or the order of your keystrokes. AI is off by default. App classification, reports and the annual journal all work locally. You can pause tracking or exclude specific apps at any time.

> This guide covers Snoop 1.0. The screenshots use sample data.

## From a day to a year

### What was I doing at 2 pm?

In Overview, the Cat diary shows which app spent the longest time in the foreground and when you were most active. In this example, Visual Studio Code was in the foreground for **2 h 34 min**. Click **Peak** in the diary or the 2 pm bar on the chart to jump to that hour on the timeline.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-detail-dark.webp">
  <img src="docs/images/timeline-detail.webp" width="100%" alt="Timeline detail showing switches between Visual Studio Code, Chrome and PowerShell after 2 pm. The shading of each block indicates input activity.">
</picture>

Each row represents an app. Read across the rows to see when you switched from your editor to a browser or terminal. Scroll over the ruler to zoom in on a few minutes, drag to move along the timeline or click a block to highlight an app.

**Why does 9 h 54 min of foreground time show only 4 h 45 min of active input?** Your browser stays in the foreground while you read, even when your hands are still. Only intervals with a key press, click or scroll count toward active input. Moving the mouse alone adds distance without increasing active time.

### How many times did I hit Backspace?

This example shows **24,482 key presses** in a day. In the **Top keys** list at the bottom left, Space comes first with 1,996 presses, followed by Backspace (Bksp) with 1,338.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/heatmap-dark.webp">
  <img src="docs/images/heatmap.webp" width="100%" alt="The 3D keyboard in the Input view uses color to show how often each key was pressed. The panels below show the top keys and click counts for each mouse button.">
</picture>

Press a few keys in **Input** and watch the 3D keyboard and the cat’s paws react. How many of those 1,338 Backspace presses were in VS Code? Start on the timeline.

1. Select Visual Studio Code and switch to **Input**. Snoop keeps the selected date and app.
2. Click Backspace on the heatmap or select it under **Top keys**. The detail view shows the total for that app on that day. The hourly chart shows when you used it most.
3. Switch back to all apps to compare the distributions. Click the key again or press `Esc` to return to mouse button counts.

Switch between 2D and 3D keyboards, rotate or zoom the 3D view, or show activity as bars. Choose an 87-key or 104-key layout, or import a custom KLE layout under Settings → Keyboard layout. [Navigation and filters (中文)](docs/页面功能与交互关系.md)

### What changed since last week?

**Patterns** compares consecutive weeks or months. This week’s **52 h 57 min** of foreground time is only 35 minutes less than last week’s total. The app rankings at the bottom right show a bigger shift. Time in Visual Studio Code fell by 17.9%, while time in Word rose by 13.2%.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/patterns-dark.webp">
  <img src="docs/images/patterns.webp" width="100%" alt="Weekly Patterns view. The activity map highlights Monday from 3 to 4 pm as the busiest hour. The charts below compare daily foreground time and app usage across two weeks.">
</picture>

Compare the pairs of bars at the bottom left to find the day with the biggest change. In the activity map above, click a populated cell to open that hour on the timeline. In a monthly view, several Mondays can share a cell. Snoop opens the most recent one with activity for that hour.

### Where did my time go this month?

Open a monthly report under **Reports → Month**. Select **Comparison** to see how your daily average active time changed from last month. Did development tools take up a larger share of your time in the second half of the month? Open **All data** and check the **Development** row under **First half → Second half**.

Search daily, weekly and monthly reports by date or title and read them full screen. To share one, choose **Add a note** at the bottom, then copy the image or save it as a PNG. Once you’ve set up AI, you can request **AI insights** for an archived report without changing its original statistics.

On launch, Snoop fills in missing reports for yesterday, last week and last month if they meet the activity thresholds. Select a date to generate an older report manually.

### A year in your own journal

Go to **Reports → Year** to preview the [journal cover](docs/images/annual.webp). **You can seal a year only once.** Opening the cover does not seal it. Once you confirm, the journal includes records up to that moment or the end of the selected year, whichever comes first. Fewer than 14 active days produce a short note. For a complete year, wait until the year ends before confirming. A full journal includes shareable postcards and a year in review. [Generation and sharing guide (中文)](docs/报告与年度手账.md)

## Install

> **Back up your data before upgrading to 1.0.** Find the database path in Settings, quit Snoop from the system tray, then back up the entire folder containing `snoop.db`. Snoop encrypts the database on first launch. Older versions can’t open the encrypted file.

Choose an installer under **Assets** on [GitHub Releases](https://github.com/Nerakolox/Snoop/releases/latest). Windows installers are unsigned. For macOS signing and notarization, check the notes for your release. Verify the source and compare the SHA-256 hash with `checksums.txt` from the same release.

| System | Filename suffix | Installation and first launch |
| --- | --- | --- |
| Windows 10/11 x64 | `_x64-setup.exe` | Run the installer and approve the administrator prompt. If Snoop doesn't record keyboard or mouse activity in a game that uses ACE or another anti-cheat system, try quitting Snoop from the system tray and restarting it as an administrator. |
| macOS (Apple Silicon) | `_aarch64.dmg` | Drag Snoop to Applications. Launch it and click **Grant access**. Drag Snoop from the floating panel into Input Monitoring and turn it on. |

**Run as administrator at login** is off by default. If running as administrator helps, turn on **Launch at login** and **Run as administrator at login** in **Settings → General**. After approving with your current Windows administrator account, you can restart immediately from the prompt to apply it right away; future logins (via Task Scheduler in the tray, normally without another prompt) and relaunches will keep administrator privileges. Turning off the administrator option or **Launch at login** removes the task and likewise prompts you to restart in standard mode.

**Linux support is in development.** There are no official Linux packages yet. Tracking capabilities differ between X11 and Wayland. See the [Linux testing guide (Chinese)](integrations/linux/README.md).

Starting with 1.0, official macOS builds must be signed with a Developer ID certificate and notarized by Apple before release. **You normally don’t need to run Terminal commands or disable macOS security protections to open Snoop for the first time.**

**On macOS, you usually won’t need to grant Input Monitoring access again when you update Snoop.** If you’re upgrading from 0.4.0 or earlier, you may need to grant access one more time.

If the old permission stops working, remove the old entry with **−** and add the new version. If the list does not accept drops, use **+** or select Snoop from the list. Quit and reopen Snoop if macOS asks. [Troubleshoot macOS permissions (中文)](docs/macos-notes.md#辅助功能与输入监听)

**Closing the window keeps tracking active.** By default, Snoop minimizes to the tray. Select Quit (退出) from the tray menu to stop it, or change the close action under Settings → General (设置 → 通用).

**To pause or exclude an app**, open Settings → Tracking & data (设置 → 采集与数据). Turn off Activity tracking or edit Ignored apps. Earlier releases call this section 采集. The same filters apply to unmapped keys. Multiple devices contribute to one total. Programmable buttons count according to the mouse or keyboard events the system reports. [Device and layout details (中文)](src-tauri/README_IMPLEMENTATION.md#多设备和国际配列)

**Snoop follows your system language by default.** It supports Simplified Chinese, English, Japanese and Korean. Chinese locales use Simplified Chinese. Unsupported languages default to English. Choose a language under Settings → General → Appearance → Language (设置 → 通用 → 外观 → 界面语言). Snoop remembers your choice.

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

Snoop encrypts the activity database with SQLCipher. On first launch after upgrading, Snoop migrates a legacy plaintext database into a temporary encrypted file in the same directory. It upgrades the schema and verifies the result before replacing the original. Allow extra disk space and close other database tools. Older releases cannot open the encrypted database. Existing `.bak` files and manual exports are not encrypted retroactively.

Snoop generates a random key locally. macOS stores it in Keychain. Windows protects it with the current user's DPAPI and saves it as `db_key.dat` alongside the database. **Copying the database alone is not a backup.** Export a SQLite snapshot before changing computers or reinstalling the OS, and keep it safe. Snoop cannot recover a lost key.

Under **Settings → Tracking & data → Local data**, you can export or import data:

- **Export JSON** saves app identifiers and selected activity fields. It cannot restore the entire database. On Windows an identifier may include a full executable path. Review the file before sharing.
- **Export SQLite** saves a standalone `.db` file with all committed data, including per-key counts, reports, categories and AI logs. It excludes the separately stored API key and app settings. **The file is not encrypted** and may contain full AI requests. Choose a new filename and store it somewhere safe.
- **Import data**: Choose the source app, then click to select a file or drag it into the drop area. Only unencrypted SQLite snapshots exported by Snoop are supported. The preview shows version information and checks older snapshots without metadata in compatibility mode.
  - **Merge new records (default)**: Preview how many records of each type will be added or skipped. Local records take precedence. Importing the same file again won’t double-count time or key presses. No restart is needed.
  - **Replace all data**: Choose **Import and restart** to back up the current database as `snoop.db.pre-import-*.bak` on startup, replace it with the snapshot and re-encrypt the local database.

Clear Data removes activity intervals, key counts within those intervals and heartbeats. **Reports, categories and AI audit logs remain.** Clear unmapped key counts under Settings → Keyboard layout and audit logs under AI → Request log. See [Collection and storage (中文)](src-tauri/README_IMPLEMENTATION.md).

</details>

## Build from source

[![Continuous integration on main](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml)

Install Node.js 22.12+ and stable Rust. Windows requires the Desktop development with C++ workload in Visual Studio Build Tools and Perl to build vendored OpenSSL. On macOS, install Xcode Command Line Tools. Run these commands from the repository root.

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
