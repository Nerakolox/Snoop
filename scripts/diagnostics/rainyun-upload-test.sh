#!/usr/bin/env bash
#
# 香港服务器 → 雨云 S3 上传诊断脚本
#
# 目的：和 Windows 本地、GitHub Runner 的测试做同条件对照，判断
# SlowDownWrite 是跨境链路问题还是服务端问题。
#
# 参数与 .github/workflows/s3-upload-test.yml 保持一致：
#   - 9 MiB 随机文件，单次 PutObject（不走分片）
#   - 同样的 Endpoint / Bucket / aws-cli 配置（虚拟主机寻址、128MB 阈值、并发 1）
#   - s3api put-object 10 次，aws s3 cp 5 次
#   - 每次用独立的 _diagnostics/ 对象名，成功即删，退出时兜底清理
#
# 凭证：不写死，用 AWS CLI Profile（默认 rainyun）或 AWS_ACCESS_KEY_ID /
# AWS_SECRET_ACCESS_KEY 环境变量。两者都支持，环境变量优先。
#
# 用法：
#   ./rainyun-upload-test.sh
#   PROFILE=rainyun PUT_ITERATIONS=10 CP_ITERATIONS=5 ./rainyun-upload-test.sh
#   KEEP_OBJECT=true ./rainyun-upload-test.sh      # 保留对象，便于在控制台核对
#
# 退出码：0 全部成功；1 有失败；2 环境/凭证检查不通过。

set -uo pipefail

ENDPOINT="${S3_ENDPOINT:-https://cn-nb1.rains3.com}"
BUCKET="${S3_BUCKET:-snoop}"
SIZE_MB="${SIZE_MB:-9}"
PUT_ITERATIONS="${PUT_ITERATIONS:-10}"
CP_ITERATIONS="${CP_ITERATIONS:-5}"
MAX_ATTEMPTS="${AWS_MAX_ATTEMPTS:-3}"
PROFILE="${PROFILE:-${AWS_PROFILE:-rainyun}}"
KEEP_OBJECT="${KEEP_OBJECT:-false}"

WORKDIR="${WORKDIR:-$(mktemp -d -t rainyun-upload-test.XXXXXX)}"
mkdir -p "$WORKDIR" || die "无法创建日志目录 $WORKDIR"
FILE="$WORKDIR/test.bin"
RESULTS="$WORKDIR/results.tsv"
KEYS="$WORKDIR/keys.txt"
SUMMARY="$WORKDIR/summary.md"
: > "$RESULTS"
: > "$KEYS"

say()  { printf '%s\n' "$*"; }
die()  { printf '[错误] %s\n' "$*" >&2; exit 2; }
rule() { printf '%s\n' "────────────────────────────────────────────────────────"; }

cleanup_objects() {
  [ "$KEEP_OBJECT" = "true" ] && return 0
  [ -s "$KEYS" ] || return 0
  say "清理残留测试对象…"
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    aws s3api delete-object --bucket "$BUCKET" --key "$key" \
      --endpoint-url "$ENDPOINT" --profile "$PROFILE" --no-cli-pager >/dev/null 2>&1
  done < "$KEYS"
}
trap cleanup_objects EXIT

# ── 环境检查 ────────────────────────────────────────────────
command -v aws   >/dev/null 2>&1 || die "未找到 aws，请先安装 AWS CLI v2"
command -v curl  >/dev/null 2>&1 || die "未找到 curl"

AWS_VER=$(aws --version 2>&1 | awk '{print $1}')
say "aws-cli: $AWS_VER"

# 用独立的 config 文件，避免改动服务器上已有的 ~/.aws/config。
export AWS_CONFIG_FILE="$WORKDIR/aws-config"
cat > "$AWS_CONFIG_FILE" <<EOF
[profile $PROFILE]
region = us-east-1
output = json
s3 =
    addressing_style = virtual
    multipart_threshold = 128MB
    max_concurrent_requests = 1
EOF

HAVE_ENV_CREDS=false
if [ -n "${AWS_ACCESS_KEY_ID:-}" ] && [ -n "${AWS_SECRET_ACCESS_KEY:-}" ]; then
  HAVE_ENV_CREDS=true
fi
HAVE_PROFILE_CREDS=false
if aws configure list-profiles 2>/dev/null | grep -qx "$PROFILE"; then
  HAVE_PROFILE_CREDS=true
fi
if [ "$HAVE_ENV_CREDS" = false ] && [ "$HAVE_PROFILE_CREDS" = false ]; then
  die "找不到凭证：既没有 AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY 环境变量，也没有 profile「$PROFILE」。
       请先执行 aws configure --profile $PROFILE，或 export 环境变量。"
fi

# ── 测试文件 ────────────────────────────────────────────────
BYTES=$(( SIZE_MB * 1024 * 1024 ))
head -c "$BYTES" /dev/urandom > "$FILE" || die "生成测试文件失败"
LOCAL_MD5=$(md5sum "$FILE" | cut -d' ' -f1)
LOCAL_SHA=$(sha256sum "$FILE" | cut -d' ' -f1)
say "测试文件: $BYTES 字节  md5=$LOCAL_MD5"

# ── 网络环境 ────────────────────────────────────────────────
rule
say "== 网络环境 =="
IP=$(curl -sS --max-time 15 https://api.ipify.org 2>/dev/null \
     || curl -sS --max-time 15 https://ifconfig.me 2>/dev/null \
     || echo "查询失败")
ORG=$(curl -sS --max-time 15 https://ipinfo.io/org 2>/dev/null || echo "查询失败")
HOST=$(printf '%s' "$ENDPOINT" | sed -E 's#^https?://##; s#/.*$##')
DNS=$(getent hosts "$HOST" 2>/dev/null | head -1 || true)
for py in python3 python; do
  [ -n "${DNS:-}" ] && break
  command -v "$py" >/dev/null 2>&1 || continue
  DNS=$("$py" -c 'import socket,sys; print(socket.gethostbyname(sys.argv[1]))' "$HOST" 2>/dev/null || true)
done
[ -n "${DNS:-}" ] || DNS="解析失败"
say "出口公网 IP : $IP"
say "出口 ASN    : $ORG"
say "Endpoint DNS: $DNS"
say "Endpoint 握手: $(curl -sS -o /dev/null --max-time 20 \
  -w 'http=%{http_code} connect=%{time_connect}s tls=%{time_appconnect}s' \
  "$ENDPOINT" 2>/dev/null || echo '失败')"

# ── 单次上传 ────────────────────────────────────────────────
# $1 = 方法（put-object / s3-cp），$2 = 序号。结果追加到 $RESULTS。
run_one() {
  local method=$1 idx=$2
  local key="_diagnostics/hk-${method}-$(date -u +%Y%m%dT%H%M%SZ)-${idx}-${RANDOM}.bin"
  local out="$WORKDIR/${method}-${idx}.out"
  local dbg="$WORKDIR/${method}-${idx}.debug"
  local start end code secs speed status retries errcode reqid remote etag

  start=$(date +%s%N)
  if [ "$method" = "s3-cp" ]; then
    AWS_RETRY_MODE=adaptive AWS_MAX_ATTEMPTS="$MAX_ATTEMPTS" \
      aws s3 cp "$FILE" "s3://$BUCKET/$key" \
        --endpoint-url "$ENDPOINT" --profile "$PROFILE" \
        --cli-connect-timeout 60 --cli-read-timeout 900 \
        --no-cli-pager --debug > "$out" 2> "$dbg"
  else
    AWS_RETRY_MODE=adaptive AWS_MAX_ATTEMPTS="$MAX_ATTEMPTS" \
      aws s3api put-object --bucket "$BUCKET" --key "$key" --body "$FILE" \
        --endpoint-url "$ENDPOINT" --profile "$PROFILE" \
        --cli-connect-timeout 60 --cli-read-timeout 900 \
        --no-cli-pager --debug > "$out" 2> "$dbg"
  fi
  code=$?
  end=$(date +%s%N)
  secs=$(awk "BEGIN{printf \"%.2f\", ($end-$start)/1000000000}")
  speed=$(awk "BEGIN{s=($end-$start)/1000000000; printf \"%.2f\", (s>0? $SIZE_MB/s : 0)}")

  retries=$(grep -Eic "retry needed|response received to retry|retrying in" "$dbg" 2>/dev/null || true)
  errcode=$(grep -oE "An error occurred \([A-Za-z0-9]+\)|AWS_ERROR_[A-Z_]+" "$dbg" 2>/dev/null \
            | tail -1 | sed -E 's/.*\((.*)\)/\1/' || true)
  reqid=$(grep -oE "X-Amz-Request-Id': '[A-Za-z0-9]+'" "$dbg" 2>/dev/null \
          | tail -1 | sed -E "s/.*'([A-Za-z0-9]+)'/\1/" || true)
  remote="-"
  etag="-"

  if [ "$code" -eq 0 ]; then
    status="2xx"
    remote=$(aws s3api head-object --bucket "$BUCKET" --key "$key" \
             --endpoint-url "$ENDPOINT" --profile "$PROFILE" --no-cli-pager \
             --query ContentLength --output text 2>>"$dbg" || echo "?")
    etag=$(aws s3api head-object --bucket "$BUCKET" --key "$key" \
           --endpoint-url "$ENDPOINT" --profile "$PROFILE" --no-cli-pager \
           --query ETag --output text 2>/dev/null | tr -d '"' || echo "?")
    if [ "$remote" = "$BYTES" ] && [ "$etag" = "$LOCAL_MD5" ]; then
      say "  [$idx] ✅ 成功  HTTP $status  ${secs}s  ${speed} MiB/s  重试 ${retries:-0}"
    else
      say "  [$idx] ⚠️ 成功但校验不符  远端大小 $remote / ETag $etag（本地 $BYTES / $LOCAL_MD5）"
      status="2xx(校验不符)"
    fi
    if [ "$KEEP_OBJECT" != "true" ]; then
      aws s3api delete-object --bucket "$BUCKET" --key "$key" \
        --endpoint-url "$ENDPOINT" --profile "$PROFILE" --no-cli-pager >/dev/null 2>&1 \
        && say "      已删除 $key" || say "      ⚠️ 删除 $key 失败"
    else
      say "      保留 $key"
    fi
  else
    status=$(grep -oE "status_code'?:? ?[0-9]{3}|HTTP Status Code: ?[0-9]{3}" "$dbg" 2>/dev/null \
             | grep -oE "[0-9]{3}" | tail -1 || true)
    if [ -z "${status:-}" ] && printf '%s' "${errcode:-}" | grep -qE '^[0-9]{3}$'; then
      status="$errcode"
    fi
    [ -n "${status:-}" ] || status="—"
    say "  [$idx] ❌ 失败(exit $code)  HTTP $status  ${secs}s  重试 ${retries:-0}  错误码 ${errcode:-未知}"
    grep -E "An error occurred|AWS_ERROR_|SlowDown|AccessDenied|SignatureDoesNotMatch|Timeout" \
      "$dbg" 2>/dev/null | cut -c1-300 | head -3 | sed 's/^/      /'
  fi

  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$method" "$idx" "$code" "$status" "$secs" "$speed" "${retries:-0}" \
    "${errcode:-—}" "${reqid:-—}" "$remote" "$key" >> "$RESULTS"
  echo "$key" >> "$KEYS"
}

# ── 统计 ────────────────────────────────────────────────────
# $1 = 方法名
summarize() {
  local method=$1
  local n ok fail total_retries
  n=$(awk -F'\t' -v m="$method" '$1==m' "$RESULTS" | wc -l)
  [ "$n" -gt 0 ] || { say "  $method: 无样本"; return 0; }
  ok=$(awk -F'\t' -v m="$method" '$1==m && $3==0' "$RESULTS" | wc -l)
  fail=$(( n - ok ))
  total_retries=$(awk -F'\t' -v m="$method" '$1==m {s+=$7} END{print s+0}' "$RESULTS")

  local timing speed
  timing=$(awk -F'\t' -v m="$method" '$1==m{print $5}' "$RESULTS" | sort -n | awk '
    {n++; a[n]=$1; s+=$1}
    END{printf "最小 %.2fs / 中位 %.2fs / 最大 %.2fs / 平均 %.2fs", a[1],
        (n%2 ? a[(n+1)/2] : (a[n/2]+a[n/2+1])/2), a[n], s/n}')
  speed=$(awk -F'\t' -v m="$method" '$1==m{print $6}' "$RESULTS" | sort -n | awk '
    {n++; a[n]=$1; s+=$1}
    END{printf "最小 %.2f / 中位 %.2f / 最大 %.2f MiB/s", a[1],
        (n%2 ? a[(n+1)/2] : (a[n/2]+a[n/2+1])/2), a[n]}')

  say "  $method: 成功 $ok/$n，失败 $fail，累计重试 $total_retries"
  say "    耗时 $timing"
  say "    速度 $speed"
}

# ── 主流程 ──────────────────────────────────────────────────
rule
say "== s3api put-object × $PUT_ITERATIONS =="
for i in $(seq 1 "$PUT_ITERATIONS"); do
  run_one "put-object" "$i"
  sleep 2
done

rule
say "== aws s3 cp × $CP_ITERATIONS =="
for i in $(seq 1 "$CP_ITERATIONS"); do
  run_one "s3-cp" "$i"
  sleep 2
done

# ── 汇总 ────────────────────────────────────────────────────
rule
say "== 汇总 =="
summarize "put-object"
summarize "s3-cp"

TOTAL=$(wc -l < "$RESULTS")
FAILED=$(awk -F'\t' '$3!=0' "$RESULTS" | wc -l)
say "  合计 $TOTAL 次，失败 $FAILED 次"

{
  echo "# 香港服务器 → 雨云上传测试"
  echo
  echo "| 项目 | 值 |"
  echo "|---|---|"
  echo "| 主机 | $(hostname) |"
  echo "| aws-cli | $AWS_VER |"
  echo "| 出口 IP | $IP |"
  echo "| 出口 ASN | $ORG |"
  echo "| Endpoint | $ENDPOINT |"
  echo "| Bucket | $BUCKET |"
  echo "| 文件大小 | $BYTES 字节（md5 $LOCAL_MD5） |"
  echo "| 测试时间 | $(date -u +%Y-%m-%dT%H:%M:%SZ) |"
  echo
  echo "| 方法 | 次数 | 成功 | 失败 | 失败明细 |"
  echo "|---|---|---|---|---|"
  for m in put-object s3-cp; do
    n=$(awk -F'\t' -v m="$m" '$1==m' "$RESULTS" | wc -l)
    [ "$n" -gt 0 ] || continue
    ok=$(awk -F'\t' -v m="$m" '$1==m && $3==0' "$RESULTS" | wc -l)
    detail=$(awk -F'\t' -v m="$m" '$1==m && $3!=0 {printf "%s:%s ", $4, $8}' "$RESULTS")
    echo "| $m | $n | $ok | $((n-ok)) | ${detail:-—} |"
  done
  echo
  echo "| 方法 | # | 结果 | HTTP | 耗时(s) | 速度(MiB/s) | 重试 | 错误码 | 请求 ID | 远端大小 |"
  echo "|---|---|---|---|---|---|---|---|---|---|"
  while IFS=$'\t' read -r m idx code st secs spd ret err rid rem _key; do
    if [ "$code" = "0" ]; then r="✅"; else r="❌"; fi
    echo "| $m | $idx | $r | $st | $secs | $spd | $ret | $err | $rid | $rem |"
  done < "$RESULTS"
  echo
  echo "日志目录：$WORKDIR"
} > "$SUMMARY"

rule
say "明细已写入: $SUMMARY"
say "调试日志目录: $WORKDIR（含 Authorization 头，勿外传；如需归档请先脱敏）"

[ "$FAILED" -eq 0 ] && exit 0 || exit 1
