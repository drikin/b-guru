#!/usr/bin/env bash
# Upside-down check of the Android app in the emulator (run by release.sh before it builds).
#
#   native/android/scripts/orientation-check.sh [OUT_DIR]
#   AVD=Medium_Phone_API_37.0 GPU=auto|host|swiftshader_indirect|angle_indirect  (when it starts the emulator)
#
# Builds the debug APK, opens it with the offline demo (`--ez demo true`: no token, nothing sent)
# on each screen — chat, timeline, jukebox playing (and after background → foreground), ☗ board,
# 🎮, the picture viewer, landscape — in light and dark, takes a screenshot of each
# (adb exec-out screencap) and reads them with native/mac/scripts/orientation-check.swift
# (Vision: upright must read clearly better than mirrored top to bottom). The ☗ screens (playing,
# watching; portrait and on its side) also check that the whole board is on screen (the debug app's
# log line `board-visible:`). Exit 0 = every screen upright and every board whole, 1 = something
# upside down (or unreadable) or a board cut off, 2 = could not run.
# Starts the emulator when none is running and closes it again; puts back dark mode and
# rotation; stops only the processes it started itself.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb"
EMU="$SDK/emulator/emulator"
AVD="${AVD:-Medium_Phone_API_37.0}"
GPU="${GPU:-auto}"
PKG=fm.backspace.bguru.chat.debug
ACT="$PKG/fm.backspace.bguru.chat.MainActivity"
CHECK="$ROOT/../mac/scripts/orientation-check.swift"
OUT="${1:-$(mktemp -d -t bguru-android-orientation)}"
mkdir -p "$OUT"
[ -x "$ADB" ] && [ -f "$CHECK" ] || { echo "adb or orientation-check.swift missing" >&2; exit 2; }

echo "=== build (debug) ==="
./gradlew -q :app:assembleDebug
APK="$ROOT/app/build/outputs/apk/debug/app-debug.apk"

STARTED_EMU=""
SERVER=""
NIGHT=""
ROT_AUTO=""
ROT_USER=""
cleanup() {
  [ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null || true
  if "$ADB" get-state >/dev/null 2>&1; then
    "$ADB" shell am force-stop "$PKG" >/dev/null 2>&1 || true
    [ -n "$NIGHT" ] && "$ADB" shell cmd uimode night "$NIGHT" >/dev/null 2>&1 || true
    [ -n "$ROT_USER" ] && "$ADB" shell settings put system user_rotation "$ROT_USER" >/dev/null 2>&1 || true
    [ -n "$ROT_AUTO" ] && "$ADB" shell settings put system accelerometer_rotation "$ROT_AUTO" >/dev/null 2>&1 || true
    if [ -n "$STARTED_EMU" ]; then
      "$ADB" emu kill >/dev/null 2>&1 || true
      for _ in $(seq 30); do "$ADB" get-state >/dev/null 2>&1 || break; sleep 1; done # gone before we return
    fi
  fi
}
trap cleanup EXIT

if ! "$ADB" get-state >/dev/null 2>&1; then
  echo "=== start emulator $AVD (gpu $GPU) ==="
  "$EMU" -avd "$AVD" -no-window -no-audio -no-snapshot-save -no-boot-anim -gpu "$GPU" >"$OUT/emulator.log" 2>&1 &
  STARTED_EMU=1
  "$ADB" wait-for-device
fi
# One device only: with a phone plugged in (or a second emulator) adb would pick at random
# (2026-12-07). An emulator wins; ANDROID_SERIAL set by the caller is kept.
if [ -z "${ANDROID_SERIAL:-}" ]; then
  ANDROID_SERIAL="$("$ADB" devices | awk '/^emulator-[0-9]+\tdevice/ {print $1; exit}')"
  [ -n "$ANDROID_SERIAL" ] || ANDROID_SERIAL="$("$ADB" devices | awk 'NR>1 && /\tdevice$/ {print $1; exit}')"
  export ANDROID_SERIAL
fi
echo "device: $ANDROID_SERIAL"
"$ADB" shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'
"$ADB" logcat -b crash -c >/dev/null 2>&1 || true
"$ADB" install -r "$APK" >/dev/null

# The demo's photos and jukebox audio, served from this Mac (the emulator sees it as 10.0.2.2).
MEDIA="$OUT/media"
mkdir -p "$MEDIA"
swift "$CHECK" --make-photo "$MEDIA/photo1.jpg"
for i in 2 3 4; do cp "$MEDIA/photo1.jpg" "$MEDIA/photo$i.jpg"; done
command -v ffmpeg >/dev/null && ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=440:duration=120" -ac 1 -b:a 64k "$MEDIA/test.mp3" || true
# The timeline's display examples (TimelineStore.demoParity): photos tall/wide/square, a GIF, a clip, a sound.
if command -v ffmpeg >/dev/null; then
  ff() { ffmpeg -loglevel error -y "$@" || true; }
  ff -f lavfi -i "testsrc2=size=1600x800:duration=1" -frames:v 1 "$MEDIA/parity-wide.jpg"
  ff -f lavfi -i "smptebars=size=900x1950:duration=1" -frames:v 1 "$MEDIA/parity-tall.jpg"
  ff -f lavfi -i "mandelbrot=size=800x800" -frames:v 1 "$MEDIA/parity-square.jpg"
  ff -f lavfi -i "testsrc=size=320x240:rate=12:duration=3" -vf "split[a][b];[a]palettegen[p];[b][p]paletteuse" -loop 0 "$MEDIA/parity-anim.gif"
  ff -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=6" -f lavfi -i "sine=frequency=330:duration=6" -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest -movflags +faststart "$MEDIA/parity-clip.mp4"
  ff -f lavfi -i "sine=frequency=523:duration=12" -c:a aac -b:a 64k "$MEDIA/parity-voice.m4a"
fi
PORT=""
for p in 8790 8791 8792 8793 8794 8795 8796 8797; do # never 8765 (the VLOG dashboard)
  lsof -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 || { PORT=$p; break; }
done
[ -n "$PORT" ] || { echo "no free port for the demo media" >&2; exit 2; }
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$MEDIA" >/dev/null 2>&1 &
SERVER=$!
BASE="http://10.0.2.2:$PORT"

NIGHT="$("$ADB" shell cmd uimode night | sed -E 's/.*: *//' | tr -d '\r')"
ROT_AUTO="$("$ADB" shell settings get system accelerometer_rotation | tr -d '\r')"
ROT_USER="$("$ADB" shell settings get system user_rotation | tr -d '\r')"
"$ADB" shell settings put system accelerometer_rotation 0
"$ADB" shell settings put system user_rotation 0

# Run a command, but give up after SECS (macOS has no `timeout`). `am start -W` waited forever once
# ("Activity not started, its current task has been brought to the front") and held a release for 90 min.
within() { # SECS CMD…
  local secs="$1"; shift
  "$@" & local pid=$!
  ( sleep "$secs"; kill "$pid" 2>/dev/null ) & local guard=$!
  wait "$pid" 2>/dev/null; local rc=$?
  kill "$guard" 2>/dev/null; wait "$guard" 2>/dev/null
  return "$rc"
}
launch() { # EXTRAS… (the first start after an install can open the sign-in page: start twice)
  for _ in 1 2; do
    "$ADB" shell am force-stop "$PKG"
    sleep 1
    within 30 "$ADB" shell am start -W -n "$ACT" --ez demo true --es demo_jukebox "$BASE" "$@" >/dev/null || true
    sleep 2
  done
}
SHOTS=()
CRASHES=()
# A screen is taken once it stops changing (two captures alike, up to 12 s: a cold emulator can need more than
# the fixed 4 s that was here — 2026-12-06 failed once and passed on the rerun). A crashed or gone app is
# reported as such, not as "upside down".
grab() { # NAME
  local f="$OUT/$1.png" prev="" cur="" i
  sleep 2
  for i in $(seq 12); do
    "$ADB" exec-out screencap -p >"$f"
    cur="$(md5 -q "$f")"
    [ "$cur" = "$prev" ] && break
    prev="$cur"
    sleep 1
  done
  SHOTS+=("$f")
  if [ -z "$("$ADB" shell pidof "$PKG" | tr -d '\r')" ] || "$ADB" logcat -d -b crash 2>/dev/null | grep -q "$PKG"; then
    CRASHES+=("$1: $("$ADB" logcat -d -b crash 2>/dev/null | grep -m1 -E 'Exception|Error' | tr -d '\r')")
    "$ADB" logcat -d -b crash >"$OUT/$1-crash.txt" 2>/dev/null || true
    "$ADB" logcat -b crash -c >/dev/null 2>&1 || true
  fi
}
shot() { local name="$1"; shift; launch "$@"; grab "$name"; }
# A ☗ board screen: also whether the whole board is on screen. The debug app logs it
# (ShogiView.kt: `board-visible: whole|cut need=<board px> shown=<px on screen>`).
BOARD=()
BOARD_SHOTS=()
BOARD_FAIL=0
board() { # NAME EXTRAS…
  local name="$1"; shift
  "$ADB" logcat -c
  shot "$name" "$@"
  # Read with a lower bar below: a portrait board screen holds little text (12 characters on 2026-12-07, the default
  # bar exactly — likely the 2026-12-06 one-off failure), and the board itself is checked right here.
  BOARD_SHOTS+=("${SHOTS[${#SHOTS[@]}-1]}")
  unset 'SHOTS[${#SHOTS[@]}-1]'
  SHOTS=("${SHOTS[@]}")
  # The app logs while the board moves into place too: wait (up to 10 s) for the last line to say whole.
  local line="" i
  for i in $(seq 10); do
    line="$("$ADB" logcat -d -s BguruShogi:I | grep 'board-visible:' | tail -1 | sed -E 's/.*board-visible: //' | tr -d '\r' || true)"
    case "$line" in whole*) break ;; esac
    sleep 1
  done
  case "$line" in
    whole*) BOARD+=("ok   $name.png: board whole ($line)") ;;
    *) BOARD+=("FAIL $name.png: board ${line:-not reported} — cut off"); BOARD_FAIL=1 ;;
  esac
}

for look in no yes; do
  name="$([ "$look" = yes ] && echo dark || echo light)"
  "$ADB" shell cmd uimode night "$look" >/dev/null
  shot "$name-chat"
  shot "$name-timeline" --es demo_tab timeline
  shot "$name-jukebox" --es demo_tab jukebox --ez demo_jukebox_play true
  # Background → foreground while it plays.
  "$ADB" shell input keyevent HOME; sleep 2
  within 30 "$ADB" shell am start -n "$ACT" >/dev/null || true; grab "$name-jukebox-resumed"
  board "$name-shogi" --es demo_open shogi
  board "$name-shogi-watch" --es demo_open shogi --es demo_shogi_game watch
  shot "$name-minigame" --es demo_open minigame
  shot "$name-viewer" --es demo_images "$BASE" --es demo_open viewer
done
"$ADB" shell cmd uimode night "$NIGHT" >/dev/null
# Turned to landscape and back.
launch
"$ADB" shell settings put system user_rotation 1; grab "landscape-chat"
"$ADB" shell settings put system user_rotation 0; grab "portrait-again"
# A phone on its side: ☗ (playing, watching) and 🎮 beside the chat, the whole board on screen
# (2026-10-21: above the chat only its top rows showed). Light and dark.
"$ADB" shell settings put system user_rotation 1
for look in no yes; do
  name="landscape-$([ "$look" = yes ] && echo dark || echo light)"
  "$ADB" shell cmd uimode night "$look" >/dev/null
  board "$name-shogi" --es demo_open shogi
  board "$name-shogi-watch" --es demo_open shogi --es demo_shogi_game watch
  shot "$name-minigame" --es demo_open minigame
done
"$ADB" shell cmd uimode night "$NIGHT" >/dev/null
"$ADB" shell settings put system user_rotation 0

echo "=== ${#SHOTS[@]} screens in $OUT ==="
# The check itself must catch a flipped screen: a copy of the first one, mirrored top to bottom.
FLIP="$OUT/selftest-flipped.png"
sips -f vertical "${SHOTS[0]}" --out "$FLIP" >/dev/null
if swift "$CHECK" "$FLIP" >/dev/null; then
  echo "selftest: a flipped screenshot passed — the check is not working" >&2
  exit 2
fi
echo "selftest ok: the flipped copy of ${SHOTS[0]##*/} is caught"
RC=0
swift "$CHECK" "${SHOTS[@]}" || RC=1
swift "$CHECK" --min 8 "${BOARD_SHOTS[@]}" || RC=1
echo "=== the ☗ board on screen (${#BOARD[@]} screens) ==="
printf '%s\n' "${BOARD[@]}"
[ "$BOARD_FAIL" = 0 ] || RC=1
if [ "${#CRASHES[@]}" -gt 0 ]; then
  echo "=== THE APP CRASHED OR WAS GONE on ${#CRASHES[@]} screen(s) (logs: $OUT/*-crash.txt) ===" >&2
  printf '  %s\n' "${CRASHES[@]}" >&2
  RC=1
fi
exit "$RC"
