#!/usr/bin/env node
// 编译正式版浏览器本机通信程序（snoop-browser-native-host），并放到 Tauri externalBin 期望路径。
//
// 用法:
//   node scripts/build-browser-host.mjs
//   node scripts/build-browser-host.mjs --target aarch64-apple-darwin

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BINARIES_DIR = join(ROOT, 'src-tauri', 'binaries');

function detectHostTriple() {
  const output = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const match = /^host:\s*(\S+)$/m.exec(output);
  if (!match) {
    throw new Error('无法从 rustc -vV 获取默认 target triple');
  }
  return match[1];
}

function parseTargetArg(argv) {
  const idx = argv.indexOf('--target');
  if (idx >= 0) {
    const val = argv[idx + 1];
    if (!val || val.startsWith('-')) {
      throw new Error('--target 后面必须指定目标三元组');
    }
    return val;
  }
  return process.env.TAURI_ENV_TARGET_TRIPLE || detectHostTriple();
}

const target = parseTargetArg(process.argv.slice(2));
const isWindowsTarget = target.includes('windows');
const ext = isWindowsTarget ? '.exe' : '';
// Both release workflows call this entry point before Tauri bundles the sidecars.
for (const [crate, binary] of [['native-host', 'snoop-browser-native-host'], ['mcp-bridge', 'snoop-mcp']]) {
  const crateDir = join(ROOT, 'src-tauri', crate);
  const manifestPath = join(crateDir, 'Cargo.toml');
  const targetDir = join(crateDir, 'target');

  console.log(`编译 ${binary} (${target})...`);
  execFileSync(
    'cargo',
    [
      'build',
      '--release',
      '--locked',
      '--manifest-path',
      manifestPath,
      '--target-dir',
      targetDir,
      '--target',
      target,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );

  const built = join(targetDir, target, 'release', `${binary}${ext}`);
  const dest = join(BINARIES_DIR, `${binary}-${target}${ext}`);

  mkdirSync(BINARIES_DIR, { recursive: true });
  copyFileSync(built, dest);
  if (!isWindowsTarget) {
    chmodSync(dest, 0o755);
  }

  const { size } = statSync(dest);
  if (size === 0) {
    throw new Error(`产物为空: ${dest}`);
  }
  console.log(`✔ 已就绪: ${dest} (${size} bytes)`);
}
