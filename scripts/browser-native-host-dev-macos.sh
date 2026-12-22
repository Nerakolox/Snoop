#!/usr/bin/env bash
set -euo pipefail

repo="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
action="${1:-}"
desktop="${2:-$repo/src-tauri/target/debug/snoop}"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script is for macOS." >&2
  exit 1
fi
if [ "$action" != "install" ] && [ "$action" != "remove" ]; then
  echo "Usage: bash scripts/browser-native-host-dev-macos.sh install|remove [path/to/development/snoop]" >&2
  exit 1
fi

if [ "$(basename -- "$desktop")" != "snoop" ]; then
  echo "Use the development snoop executable." >&2
  exit 1
fi
# Resolve existing directory symlinks while allowing removal of a registration
# whose old build directory has already been deleted.
desktop_dir="$(python3 -c 'import pathlib,sys; print(pathlib.Path(sys.argv[1]).parent.resolve())' "$desktop")"
case "$desktop_dir/" in
  *.app/*) echo "Use the development executable outside a signed application bundle." >&2; exit 1 ;;
esac
desktop="$desktop_dir/snoop"
host="$desktop_dir/snoop-browser-native-host-dev"

if [ "$action" = "install" ]; then
  if [ ! -x "$desktop" ]; then
    echo "Build the development desktop first." >&2
    exit 1
  fi
  if [ -L "$desktop" ]; then
    echo "Pass the actual desktop executable path instead of a symlink." >&2
    exit 1
  fi
  if [ -L "$host" ] || { [ -e "$host" ] && [ ! -f "$host" ]; }; then
    echo "Expected a regular file or an unused development host path: $host" >&2
    exit 1
  fi
  crate="$repo/src-tauri/native-host"
  host_target="$(rustc -vV | sed -n 's/^host: //p')"
  if [ -z "$host_target" ]; then
    echo "Could not determine the native Rust target." >&2
    exit 1
  fi
  cargo build --locked --manifest-path "$crate/Cargo.toml" --target-dir "$crate/target" --target "$host_target"
  cp "$crate/target/$host_target/debug/snoop-browser-native-host" "$host"
  codesign --force --sign - "$host"
fi

python3 - "$action" "$host" <<'PY'
import json
import os
import pathlib
import sys
import tempfile

action = sys.argv[1]
host = pathlib.Path(sys.argv[2])
name = "org.feedra.snoop.dev.browser"
origin = "chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/"
manifest = {
    "name": name,
    "description": "Snoop development browser bridge",
    "path": str(host),
    "type": "stdio",
    "allowed_origins": [origin],
}
support = pathlib.Path.home() / "Library" / "Application Support"
paths = [
    support / "Google" / "Chrome" / "NativeMessagingHosts" / f"{name}.json",
    support / "Microsoft Edge" / "NativeMessagingHosts" / f"{name}.json",
]
for path in paths:
    if action == "install":
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temporary:
            json.dump(manifest, temporary)
            temporary.write("\n")
        os.replace(temporary.name, path)
    elif path.is_file():
        try:
            with path.open(encoding="utf-8") as registered:
                current = json.load(registered)
        except (OSError, ValueError):
            continue
        if isinstance(current, dict) and all(current.get(key) == manifest[key] for key in ["name", "path", "type", "allowed_origins"]):
            path.unlink()

if action == "remove" and host.is_file():
    host.unlink()
PY

echo "Development native host registration $action completed."
