#!/usr/bin/env bash
# iPhone/iPad UI tests on the offline demo (BGURU_DEMO=1: no token, nothing sent).
#
#   native/ios/scripts/uitests.sh fast [SIMULATOR_UDID]   the quick set (about 3 to 5 min): tabs, edit, clubs, NG words, viewer
#   native/ios/scripts/uitests.sh all  [SIMULATOR_UDID]   everything (adds scroll restore, dictation, keyboard: about 15 min)
#   native/ios/scripts/uitests.sh auto [SIMULATOR_UDID]   all when the last full pass is over 24 h old, else fast
#
# testflight.sh runs `auto` (owner 2026-12-07: the quick set every release, all of it once a day). A full pass
# writes its time to ~/Library/Logs/B-guru/ios-uitests-full-pass. Exit 0 = passed. Default simulator: BGURU_SIM, else the first booted.
set -euo pipefail
MODE="${1:-fast}"
cd "$(dirname "$0")/../../mac"
UDID="${2:-${BGURU_SIM:-}}"
UDID="${UDID:-$(xcrun simctl list devices booted | grep -m1 -oE '[0-9A-F-]{36}' || true)}"
[ -n "$UDID" ] || { echo "no booted simulator" >&2; exit 2; }
STAMP="$HOME/Library/Logs/B-guru/ios-uitests-full-pass"
if [ "$MODE" = auto ]; then
  MODE=all
  if [ -f "$STAMP" ] && [ $(( $(date +%s) - $(stat -f %m "$STAMP") )) -lt 86400 ]; then MODE=fast; fi
fi
FAST=(FeatureTabsUITests TabSwitchFitUITests CatchupUITests LatestRepliesUITests SafetyUITests BeagleTalkUITests EditFlowUITests ClubVisibilityUITests MutedWordsUITests ImageViewerUITests)
ONLY=()
if [ "$MODE" = fast ]; then for t in "${FAST[@]}"; do ONLY+=("-only-testing:BguruChatiOSUITests/$t"); done
elif [ "$MODE" != all ]; then echo "usage: uitests.sh fast|all|auto [UDID]" >&2; exit 2; fi
echo "UI tests: $MODE on $UDID"
xcodegen generate >/dev/null
LOG="build/uitests-$MODE.log"
mkdir -p build
# A failed test gets one more try (2026-12-24: on a busy Mac a different one of them missed a menu or a tap each
# run, 20 min apiece). Failing twice stops the release; the ones that needed the second try are listed below.
if ! xcodebuild test -project BguruChat.xcodeproj -scheme BguruChatiOSUITests -destination "id=$UDID" \
    -derivedDataPath build/uitests -retry-tests-on-failure -test-iterations 2 \
    ${ONLY[@]+"${ONLY[@]}"} > "$LOG" 2>&1; then
  grep -E "error:|Test Case .*failed" "$LOG" | tail -20
  echo "UI TESTS FAILED (native/mac/$LOG)" >&2
  exit 1
fi
grep -E "Test Case .*failed" "$LOG" | sed -E 's/.*\[BguruChatiOSUITests\.//; s/\]//' | awk '{print "  PASSED ONLY ON THE SECOND TRY: " $0}' || true
grep -E "Test Case .*(passed|failed|skipped)" "$LOG" | sed -E 's/.*\[BguruChatiOSUITests\.//; s/\]//' | awk '{print "  " $0}'
if [ "$MODE" = all ]; then mkdir -p "$(dirname "$STAMP")"; date > "$STAMP"; fi
