#!/bin/bash
# 只在 Build 的 macos-signing 环境中运行。凭据缺失、签名或公证失败均不能降级为无签名包。
set +x
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }
[[ ${GITHUB_REF:-} == refs/heads/main && -n ${GITHUB_OUTPUT:-} ]] || fail '只允许在 main 的 Actions 中签名'
for key in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  [[ -n ${!key:-} ]] || fail "请在 macos-signing 环境中配置 $key"
done
[[ $APPLE_SIGNING_IDENTITY == "Developer ID Application: "*" ($APPLE_TEAM_ID)" ]] || fail '发行证书名称与 Team ID 不匹配'

target=aarch64-apple-darwin
bundle="src-tauri/target/$target/release/bundle"
app="$bundle/macos/Snoop.app"
dmg="$bundle/dmg/Snoop_${VERSION}_aarch64.dmg"

# Tauri 从 Base64 的 p12 创建临时钥匙串，对 .app（含内置的本机通信程序）签名、公证、附票，再打包并签名 DMG。
node_modules/.bin/tauri bundle --ci --target "$target" --bundles app,dmg --config src-tauri/tauri.bundle.conf.json
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD

verify_signature() {
  local file=$1 details
  shift
  codesign --verify --strict --verbose=2 "$@" "$file"
  details=$(codesign --display --verbose=4 "$file" 2>&1)
  grep -Fxq "Authority=$APPLE_SIGNING_IDENTITY" <<< "$details" || fail "发行签名身份不符：$file"
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$details" || fail "签名团队不符：$file"
}

host="$app/Contents/MacOS/snoop-browser-native-host"
[[ -x "$host" ]] || fail "Snoop.app 缺少浏览器本机通信程序：$host"
verify_signature "$host"
bridge="$app/Contents/MacOS/snoop-mcp"
[[ -x "$bridge" ]] || fail "Missing MCP bridge $bridge"
verify_signature "$bridge"
verify_signature "$app" --deep
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
verify_signature "$dmg"

# Tauri 没有为外层 DMG 附票。只在 Apple 明确接受后附票，再计算发布用的 SHA-256。
result=$(xcrun notarytool submit "$dmg" --wait --output-format json \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD")
unset APPLE_ID APPLE_PASSWORD
submission=$(jq -er '.id | select(type == "string" and length > 0)' <<< "$result")
status=$(jq -er '.status' <<< "$result")
echo "DMG 公证 $submission: $status"
[[ $status == Accepted ]] || fail "DMG 未通过公证，请使用 notarytool log $submission 查看原因"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
verify_signature "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
printf 'notarization_id=%s\n' "$submission" >> "$GITHUB_OUTPUT"
