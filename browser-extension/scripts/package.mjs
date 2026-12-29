#!/usr/bin/env node
// 构建并打包商店上传用 ZIP 或官方离线安装 ZIP。
//
// 用法（在 browser-extension 目录或仓库根目录通过 npm --prefix browser-extension run package）:
//   node scripts/package.mjs [--offline] [--out <输出目录>]

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(EXT_ROOT, '..');
const args = process.argv.slice(2);
const offline = args.includes('--offline');
const distDir = join(EXT_ROOT, offline ? 'dist-offline' : 'dist');
const outIdx = args.indexOf('--out');
const outDir = outIdx >= 0 && args[outIdx + 1]
  ? resolve(args[outIdx + 1])
  : join(REPO_ROOT, 'release');

const pkg = JSON.parse(readFileSync(join(EXT_ROOT, 'package.json'), 'utf8'));
const manifestSrc = JSON.parse(readFileSync(join(EXT_ROOT, 'manifest.json'), 'utf8'));
if (pkg.version !== manifestSrc.version) {
  throw new Error(`package.json (${pkg.version}) 与 manifest.json (${manifestSrc.version}) 版本不一致`);
}

const buildScript = offline ? 'build:offline' : 'build';
const buildOptions = { cwd: EXT_ROOT, stdio: 'inherit' };
if (process.platform === 'win32') {
  execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd', 'run', buildScript], buildOptions);
} else {
  execFileSync('npm', ['run', buildScript], buildOptions);
}

const builtManifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8'));
if (offline) {
  const offlineKey = readFileSync(join(EXT_ROOT, 'scripts', 'offline-extension-key.txt'), 'utf8');
  if (builtManifest.key !== offlineKey) {
    throw new Error('离线扩展包的 key 与固定公钥不一致');
  }
} else if (Object.hasOwn(builtManifest, 'key')) {
  throw new Error('商店上传包不应包含 key 字段');
}

mkdirSync(outDir, { recursive: true });
const zipName = `snoop-browser-extension${offline ? '-offline' : ''}-${pkg.version}.zip`;
const zipPath = join(outDir, zipName);
if (existsSync(zipPath)) rmSync(zipPath);

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Compress-Archive -Path '${join(distDir, '*').replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force -ErrorAction Stop`,
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync(
    'zip',
    ['-r', '-X', zipPath, '.', '-x', '*.DS_Store', '__MACOSX/*'],
    { cwd: distDir, stdio: 'inherit' },
  );
}

const bytes = readFileSync(zipPath);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const { size } = statSync(zipPath);
writeFileSync(join(outDir, `${zipName}.sha256`), `${sha256}  ${zipName}\n`);

console.log(`\n✔ 扩展安装包已生成: ${zipPath} (${size} bytes)`);
console.log(`  SHA-256: ${sha256}`);
