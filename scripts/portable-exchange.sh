#!/bin/sh
# Cross-install exchange test: Codeboard <-> RoadBoard portable project files (contract v1).
#
#   CODEBOARD_DIR                  Codeboard checkout (default d:/work/codeboard)
#   PORTABLE_TEST_DATABASE_URL     Postgres for the RoadBoard side
#                                  (default: the rb-p2-pg container on 127.0.0.1:15432)
#   EXCHANGE_TAMPER=1              negative control: step 3 imports a tampered copy of cb-origin
#
# Prints EXCHANGE OK and exits 0 only if the four byte comparisons (modulo the generator line)
# hold; any failing step or comparison exits 1.

RB_DIR=$(cd "$(dirname "$0")/.." && pwd)
CODEBOARD_DIR=${CODEBOARD_DIR:-d:/work/codeboard}
PORTABLE_TEST_DATABASE_URL=${PORTABLE_TEST_DATABASE_URL:-postgresql://roadboard:roadboard@127.0.0.1:15432/roadboard}
export PORTABLE_TEST_DATABASE_URL

TAG="$(date +%s)$$"
WORK=$(mktemp -d)
mkdir -p "$WORK/tamper"
if command -v cygpath >/dev/null 2>&1; then
  PORTABLE_EXCHANGE_DIR=$(cygpath -m "$WORK")
else
  PORTABLE_EXCHANGE_DIR=$WORK
fi
export PORTABLE_EXCHANGE_DIR
export PORTABLE_EXCHANGE_TAG="$TAG"
echo "exchange tag $TAG, dir $WORK"

SUFFIX=.roadboard.json

cb() {
  echo "== codeboard: $1"
  (cd "$CODEBOARD_DIR" && cargo test --locked -p codeboard-core --test portable_exchange -- --ignored --exact "$1") || {
    echo "FAILED step: codeboard $1"
    exit 1
  }
}

rb() {
  echo "== roadboard: $1"
  (cd "$RB_DIR" && corepack pnpm --filter @roadboard/core-api exec vitest run --config test/vitest.config.ts test/portable-exchange.spec.ts -t "$1") || {
    echo "FAILED step: roadboard $1"
    exit 1
  }
}

# Replaces line 5 (the generator line) with a fixed value.
norm() {
  sed '5c\
  "generator": "x",' "$1" >"$2"
}

# Step 1
printf '' >"$WORK/to-roadboard.txt"
printf '' >"$WORK/to-codeboard.txt"
cb exchange_cb_write
[ -f "$WORK/cb-origin$SUFFIX" ] || { echo "missing cb-origin$SUFFIX"; exit 1; }

# Step 2
rb rb_write
[ -f "$WORK/rb-origin$SUFFIX" ] || { echo "missing rb-origin$SUFFIX"; exit 1; }

# Step 3
if [ "$EXCHANGE_TAMPER" = 1 ]; then
  # One ASCII letter of a task title: still valid JSON, so the run reaches step 6.
  sed 's/"title": "CB write code"/"title": "CB write cade"/' "$WORK/cb-origin$SUFFIX" >"$WORK/tamper/cb-origin$SUFFIX"
  if cmp -s "$WORK/cb-origin$SUFFIX" "$WORK/tamper/cb-origin$SUFFIX"; then
    echo "tamper did not change the file"
    exit 1
  fi
  echo "tamper/cb-origin$SUFFIX" >"$WORK/to-roadboard.txt"
  echo "NEGATIVE CONTROL: step 3 imports a tampered copy"
else
  echo "cb-origin$SUFFIX" >"$WORK/to-roadboard.txt"
fi
rb rb_read

# Step 4
printf '%s\n' "rb-origin$SUFFIX" "cb-origin.rb-reexport$SUFFIX" >"$WORK/to-codeboard.txt"
cb exchange_cb_read

# Step 5
echo "rb-origin.cb-reexport$SUFFIX" >"$WORK/to-roadboard.txt"
rb rb_read

# Step 6
missing=0
for f in cb-origin rb-origin cb-origin.rb-reexport cb-origin.rb-reexport.cb-reexport \
  rb-origin.cb-reexport rb-origin.cb-reexport.rb-reexport; do
  if [ ! -f "$WORK/$f$SUFFIX" ]; then
    echo "missing expected file $f$SUFFIX"
    missing=1
  fi
done
[ "$missing" = 0 ] || exit 1

fail=0
compare() {
  norm "$WORK/$1$SUFFIX" "$WORK/a.norm"
  norm "$WORK/$2$SUFFIX" "$WORK/b.norm"
  if out=$(cmp "$WORK/a.norm" "$WORK/b.norm" 2>&1); then
    echo "same: $1 = $2"
  else
    line=$(printf '%s' "$out" | sed -n 's/.*line \([0-9][0-9]*\).*/\1/p')
    echo "DIFFERENT: $1 / $2 first differing line: ${line:-unknown (length differs)}"
    fail=1
  fi
}
compare cb-origin cb-origin.rb-reexport
compare cb-origin cb-origin.rb-reexport.cb-reexport
compare rb-origin rb-origin.cb-reexport
compare rb-origin rb-origin.cb-reexport.rb-reexport

if [ "$fail" = 0 ]; then
  echo "EXCHANGE OK"
  rm -rf "$WORK"
  exit 0
fi
echo "EXCHANGE FAILED (files kept in $WORK)"
exit 1
