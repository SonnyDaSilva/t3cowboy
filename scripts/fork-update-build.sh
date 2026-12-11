#!/usr/bin/env bash
# Builds this checkout into an unsigned macOS app for the in-app fork updater
# (apps/desktop/src/app/DesktopForkUpdate.ts). The updater runs it from a fresh checkout, before
# dependencies are installed, so it cannot be one of the Effect scripts.
#
# usage: fork-update-build.sh <Resources dir of the running app> <output dir>
set -euo pipefail

resources_dir="$1"
output_dir="$2"
cd "$(dirname "$0")/.."

case "$(uname -m)" in
  arm64) arch=arm64 rust_target=aarch64-apple-darwin ;;
  x86_64) arch=x64 rust_target=x86_64-apple-darwin ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2 && exit 1 ;;
esac

if ! command -v vp >/dev/null; then
  echo "vp (Vite+) is not on PATH, so the update cannot be built." >&2
  exit 1
fi

# Building these helpers needs Xcode 26 and Rust. The running app already has them built.
mkdir -p "native/apple-speech/build/$arch" "native/resource-monitor/target/$rust_target/release"
cp "$resources_dir/apple-speech/t3-apple-speech" "native/apple-speech/build/$arch/"
cp "$resources_dir/resource-monitor/t3-resource-monitor" "native/resource-monitor/target/$rust_target/release/"

echo "::step install"
vp install

echo "::step build"
rm -rf "$output_dir"
T3CODE_DESKTOP_REUSE_APPLE_SPEECH=true \
  T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true \
  T3CODE_DESKTOP_PLATFORM=mac \
  T3CODE_DESKTOP_TARGET=dir \
  T3CODE_DESKTOP_ARCH="$arch" \
  T3CODE_DESKTOP_OUTPUT_DIR="$output_dir" \
  vp run dist:desktop:artifact

app="$(find "$output_dir" -maxdepth 2 -name '*.app' -type d | head -n 1)"
if [ -z "$app" ]; then
  echo "The build finished without an app in $output_dir." >&2
  exit 1
fi
echo "::app $app"
