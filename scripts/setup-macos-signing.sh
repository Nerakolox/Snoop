#!/bin/bash
# 由发行者在自己的 Mac 终端运行，不能在 CI 执行。密码只通过交互输入和管道传递。
set +x
set -euo pipefail

fail() { echo "$1" >&2; exit 1; }
[[ -t 0 && -z ${CI:-} ]] || fail '请在 Mac 的交互式终端中运行此脚本。'
export GH_HOST=github.com
repo=Nerakolox/Snoop
environment=macos-signing
api="repos/$repo/environments/$environment"
p12=${1:-"$HOME/Downloads/Snoop.p12"}
[[ -f $p12 && -r $p12 ]] || fail '找不到证书，请提供 .p12 文件路径。'
[[ $(gh api "repos/$repo" --jq '.permissions.admin') == true ]] || fail "请先用有 $repo 管理权限的账号登录 gh。"

printf '目标：github.com/%s → %s（仅 main 分支）。\n' "$repo" "$environment"
printf '将用 %s 配置或覆盖 6 项 Apple 环境 Secrets，不触发构建。\n' "$p12"
IFS= read -r -s -p '输入 .p12 导出密码（不回显）：' p12_password; echo
[[ -n $p12_password ]] || fail '导出密码不能为空。'
# 只解析公开证书，不导出裸私钥。用 macOS 自带的 OpenSSL 读取钥匙串导出的 PKCS#12。
subject=$(printf '%s\n' "$p12_password" | /usr/bin/openssl pkcs12 -in "$p12" -clcerts -nokeys -passin stdin |
  /usr/bin/openssl x509 -noout -subject -nameopt sep_multiline,sname,utf8 -checkend 0) || fail '请检查 .p12 文件、密码和证书有效期。'
identity=$(sed -n 's/^[[:space:]]*CN=//p' <<< "$subject")
team=$(sed -n 's/^[[:space:]]*OU=//p' <<< "$subject")
[[ $team =~ ^[A-Z0-9]{10}$ && $identity == "Developer ID Application: "*" ($team)" ]] || fail '需要 Developer ID Application 证书。'
echo "签名身份：$identity"
IFS= read -r -p 'Apple 账户邮箱：' apple_id
[[ $apple_id == ?*@?* ]] || fail '请填写 Apple 账户邮箱。'
IFS= read -r -s -p 'Apple App 专用密码（不是账户登录密码，不回显）：' app_password; echo
[[ $app_password =~ ^[a-zA-Z]{4}(-[a-zA-Z]{4}){3}$ ]] || fail '请按 xxxx-xxxx-xxxx-xxxx 格式输入 Apple 生成的 App 专用密码。'
IFS= read -r -p "确认将证书（含加密私钥）、两个密码、邮箱、签名身份及团队 ID 写入 $repo 的 ${environment}？输入 yes 继续：" confirm
[[ $confirm == yes ]] || fail '已取消，未写入 GitHub。'

# 已有环境绝不放宽规则。新环境设置完成并回读确认后才写入任何 Secret。
existing=$(gh api --paginate "repos/$repo/environments?per_page=100" --jq '.environments[] | select(.name == "macos-signing") | .name')
if [[ -z $existing ]]; then
  gh api --silent -X PUT "$api" --input - <<'JSON'
{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
JSON
  gh api --silent -X POST "$api/deployment-branch-policies" -f name=main -f type=branch
fi
[[ $(gh api "$api" --jq '.deployment_branch_policy.custom_branch_policies') == true ]] &&
  gh api "$api/deployment-branch-policies" | jq -e '.total_count == 1 and .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"' >/dev/null ||
  fail '请在 Settings → Environments → macos-signing 中将部署规则设为只允许 main 分支（不允许标签）。未写入 Secrets。'

put_secret() { gh secret set "$1" --repo "$repo" --env "$environment"; }
printf '%s' "$identity" | put_secret APPLE_SIGNING_IDENTITY
printf '%s' "$team" | put_secret APPLE_TEAM_ID
printf '%s' "$apple_id" | put_secret APPLE_ID
printf '%s' "$app_password" | put_secret APPLE_PASSWORD
printf '%s' "$p12_password" | put_secret APPLE_CERTIFICATE_PASSWORD
/usr/bin/base64 -i "$p12" | tr -d '\r\n' | put_secret APPLE_CERTIFICATE
echo '6 项签名配置已写入，尚未触发 Build 或 Publish。'
