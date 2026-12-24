#!/usr/bin/env node
// 构建并打包可上传至 Chrome Web Store / Microsoft Edge Add-ons 的正式扩展 ZIP。
//
// 用法（在 browser-extension 目录或仓库根目录通过 npm --prefix browser-extension run package）:
//   node scripts/package.mjs [--out <输出目录>]

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(EXT_ROOT, '..');
const DIST_DIR = join(EXT_ROOT, 'dist');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = outIdx >= 0 && args[outIdx + 1]
  ? resolve(args[outIdx + 1])
  : join(REPO_ROOT, 'release');

const pkg = JSON.parse(readFileSync(join(EXT_ROOT, 'package.json'), 'utf8'));
const manifestSrc = JSON.parse(readFileSync(join(EXT_ROOT, 'manifest.json'), 'utf8'));
if (pkg.version !== manifestSrc.version) {
  throw new Error(`package.json (${pkg.version}) 与 manifest.json (${manifestSrc.version}) 版本不一致`);
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npmCmd, ['run', 'build'], { cwd: EXT_ROOT, stdio: 'inherit' });

const builtManifest = JSON.parse(readFileSync(join(DIST_DIR, 'manifest.json'), 'utf8'));
if (builtManifest.key) {
  throw new Error('正式扩展包不应包含开发用 key 字段');
}

mkdirSync(outDir, { recursive: true });
const zipName = `snoop-browser-extension-${pkg.version}.zip`;
const zipPath = join(outDir, zipName);
if (existsSync(zipPath)) rmSync(zipPath);

if (process.platform === 'win32') {
  execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${join(DIST_DIR, '*').replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync(
    'zip',
    ['-r', '-X', zipPath, '.', '-x', '*.DS_Store', '__MACOSX/*'],
    { cwd: DIST_DIR, stdio: 'inherit' },
  );
}

const bytes = readFileSync(zipPath);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const { size } = statSync(zipPath);
writeFileSync(join(outDir, `${zipName}.sha256`), `${sha256}  ${zipName}\n`);

console.log(`\n✔ 扩展安装包已生成: ${zipPath} (${size} bytes)`);
console.log(`  SHA-256: ${sha256}`);
