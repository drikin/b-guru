#!/usr/bin/env bash
# B-guru Chat for iPhone/iPad → TestFlight.
#   native/ios/scripts/testflight.sh <版>            archive + upload to App Store Connect
#   native/ios/scripts/testflight.sh <版> --no-upload  archive only (check signing)
#
# 上げる＝全員に配る（2026-12-26 確認）: TestFlight のグループは「運営」と「テスター」（会員）の 2 つだけで、どちらも全部の
# 版を自動で受け取る。アップロードすると、Apple の処理が終わりしだい会員全員に届き、本人だけに先に出す段階は無い。
#   - 上げてよいのは、オーナーが頼んだものか、全員に出す OK があるものだけ。自分から見つけた直し（品質の周・KPI など）は、
#     上げる前にオーナーに確かめる。まとめて入る他の変更も同じ。
#   - 署名や中身だけを確かめるときは --no-upload。
#   - グループの設定を変えたら（自動配信を切る・先行グループを作るなど）、ここも直す。
#
# Signing is automatic with the Apple ID signed in to Xcode (team F9349EVF2K).
# The app record must exist in App Store Connect (bundle id fm.backspace.bguru.chat).
set -euo pipefail
# Xcode's IPA step shells out to `rsync` and expects the system one; a Homebrew
# rsync earlier in PATH breaks it ("rsync error: syntax or usage error").
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
VERSION="${1:?usage: testflight.sh <版> [--no-upload]}"
UPLOAD=1
[ "${2:-}" = "--no-upload" ] && UPLOAD=0
BUILD="$(date +%Y%m%d%H%M)"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/../../mac"   # the shared project.yml lives in native/mac

# Upside-down guard (2026-10-19 / 10-21 regressions): screenshots of the offline demo in the simulator, read
# with Vision. Boots an iPhone simulator when none is running. SKIP_ORIENTATION=1 skips it.
# shellcheck source=../../scripts/release-guards.sh
. "$SCRIPT_DIR/../../scripts/release-guards.sh"
# Unit tests of the shared logic (native/mac/Tests: the same Swift as the iPhone app, run on the Mac, about 25 s).
if guard_on TESTS ios "$VERSION"; then
  echo "=== unit tests (shared logic) ==="
  xcodegen generate >/dev/null
  mkdir -p build
  if ! xcodebuild test -project BguruChat.xcodeproj -scheme BguruChatTests -destination 'platform=macOS' \
      -derivedDataPath build/unit -quiet > build/unit-tests.log 2>&1; then
    grep -E "error:|failed" build/unit-tests.log | tail -20
    echo "UNIT TESTS FAILED (see native/mac/build/unit-tests.log). Not uploading. SKIP_TESTS=1 to override (logged)." >&2
    exit 1
  fi
fi
RUN_ORIENT=0; guard_on ORIENTATION ios "$VERSION" && RUN_ORIENT=1
RUN_FREEZE=0; guard_on FREEZE ios "$VERSION" && RUN_FREEZE=1
# BGURU_SIM=<UDID> pins the simulator (other sessions on this Mac may have their own booted: the first booted is not ours).
SIM="${BGURU_SIM:-}"
if [ -n "$SIM" ]; then
  xcrun simctl boot "$SIM" 2>/dev/null || true
  xcrun simctl bootstatus "$SIM" -b >/dev/null 2>&1 || true
fi
if [ -z "$SIM" ] && { [ "$RUN_ORIENT" = 1 ] || [ "$RUN_FREEZE" = 1 ]; }; then
  SIM="$(xcrun simctl list devices booted | grep -m1 -oE '[0-9A-F-]{36}' || true)"
  if [ -z "$SIM" ]; then
    SIM="$(xcrun simctl list devices available | grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}' || true)"
    [ -n "$SIM" ] && xcrun simctl boot "$SIM" 2>/dev/null || true
    [ -n "$SIM" ] && xcrun simctl bootstatus "$SIM" -b >/dev/null 2>&1 || true
  fi
  [ -n "$SIM" ] || { echo "NO SIMULATOR for the pre-release checks. Not uploading." >&2; exit 1; }
fi
if [ "$RUN_ORIENT" = 1 ]; then
  echo "=== orientation check (simulator, offline demo) ==="
  if ! "$SCRIPT_DIR/orientation-check.sh" "$SIM"; then
    echo "ORIENTATION CHECK FAILED. Not uploading. SKIP_ORIENTATION=1 to override (logged)." >&2
    exit 1
  fi
fi
if [ "$RUN_FREEZE" = 1 ]; then
  # Freeze guard (2026-10-21: the Mac froze opening a thread with many replies; same shared screen here).
  echo "=== long-thread check (simulator, offline demo) ==="
  if ! "$SCRIPT_DIR/thread-check.sh" "$SIM"; then
    echo "LONG-THREAD CHECK FAILED: the app stopped responding with a long thread open. Not uploading. SKIP_FREEZE=1 to override (logged)." >&2
    exit 1
  fi
fi
# UI tests (owner 2026-12-07): the quick set every release, everything when the last full pass is over a day old.
if guard_on UITESTS ios "$VERSION"; then
  if [ -z "$SIM" ]; then
    SIM="$(xcrun simctl list devices booted | grep -m1 -oE '[0-9A-F-]{36}' || true)"
    [ -n "$SIM" ] || { echo "NO SIMULATOR for the UI tests. Not uploading." >&2; exit 1; }
  fi
  echo "=== UI tests (simulator, offline demo) ==="
  if ! "$SCRIPT_DIR/uitests.sh" auto "$SIM"; then
    echo "UI TESTS FAILED. Not uploading. SKIP_UITESTS=1 to override (logged)." >&2
    exit 1
  fi
fi
OUT="$PWD/build/ios-archive"
ARCHIVE="$OUT/BguruChat-$VERSION-$BUILD.xcarchive"
mkdir -p "$OUT"

echo "=== 1/3 archive $VERSION ($BUILD) ==="
xcodegen generate >/dev/null
xcodebuild -project BguruChat.xcodeproj -scheme BguruChatiOS -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$ARCHIVE" \
  MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" \
  -allowProvisioningUpdates archive 2>&1 | grep -E " error:|ARCHIVE (SUCCEEDED|FAILED)|requires a provisioning|No profiles"

echo "=== 2/3 check ==="
APP="$ARCHIVE/Products/Applications/B-guru Chat.app"
[ -d "$APP/PlugIns/BguruChatNSE.appex" ] || { echo "NSE missing" >&2; exit 1; }
[ -d "$APP/PlugIns/BguruChatShare.appex" ] || { echo "Share extension missing" >&2; exit 1; }
codesign -d --entitlements :- "$APP" 2>/dev/null | grep -A1 "aps-environment" | tail -1
if strings "$APP/B-guru Chat" | grep -q "BGURU_DEV_"; then echo "dev token hook in release binary" >&2; exit 1; fi
if strings "$APP/PlugIns/BguruChatShare.appex/BguruChatShare" | grep -q "BGURU_DEV_"; then echo "dev hook in the share extension" >&2; exit 1; fi
echo "archive OK: $ARCHIVE"

if [ "$UPLOAD" -eq 0 ]; then echo "=== 3/3 skipped (--no-upload) ==="; exit 0; fi
echo "=== 3/3 upload to App Store Connect ==="
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$SCRIPT_DIR/ExportOptions.plist" \
  -exportPath "$OUT/export-$BUILD" -allowProvisioningUpdates 2>&1 | grep -E "error|Upload|EXPORT|succeeded|failed" | tail -8
echo "uploaded $VERSION ($BUILD). TestFlight で処理が終わるまで数分〜30分ほどかかります。"
