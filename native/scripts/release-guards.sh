# Shared by the three release scripts (source it). Each pre-release guard has its own switch, and
# every skip is written down, so "we shipped without the check" is never silent (2026-12-07):
#   SKIP_TESTS=1        unit tests
#   SKIP_ORIENTATION=1  the upside-down screenshots
#   SKIP_FREEZE=1       the long-thread freeze check (iOS / Mac)
#   SKIP_UITESTS=1      the iPhone/iPad UI tests (iOS)
# The log: ~/Library/Logs/B-guru/release-skips.log (one line per skip: when, platform, version, what).

guard_on() { # guard_on NAME PLATFORM VERSION → 0 when the guard should run
  local var="SKIP_$1"
  if [ "${!var:-0}" = "1" ]; then
    mkdir -p "$HOME/Library/Logs/B-guru"
    printf '%s\t%s\t%s\tskipped %s\n' "$(date '+%Y-%m-%d %H:%M')" "$2" "$3" "$1" >> "$HOME/Library/Logs/B-guru/release-skips.log"
    echo "!!! $1 check SKIPPED ($var=1), written to ~/Library/Logs/B-guru/release-skips.log" >&2
    return 1
  fi
  return 0
}
