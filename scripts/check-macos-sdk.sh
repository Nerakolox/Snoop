#!/bin/bash
set -euo pipefail

# AppKit 按可执行文件链接的 SDK 选择原生红绿灯样式，不能只检查机器上安装的 Xcode。
binary=${1:-src-tauri/target/aarch64-apple-darwin/release/snoop}
sdk=$(xcrun vtool -show-build "$binary" | awk '$1 == "sdk" { print $2 }')
echo "Snoop 链接的 macOS SDK：${sdk:-未知}"
if [[ $sdk != 27.* ]]; then
  echo '::error::发行构建需要 macOS SDK 27.x，请检查 Xcode 选择和构建缓存。' >&2
  exit 1
fi
