#!/usr/bin/env bash
# npm-public-check.sh — verify published packages are publicly installable.
#
# Shared by /qv-fabric-2-publish and /qv-fabric-3-release.
#
# Usage:
#   bash npm-public-check.sh [--view] <work-dir> <pkg>@<version> [<pkg>@<version> ...]
#
#   --view      metadata only: an unauthenticated `npm view <pkg>@<ver> version`
#               instead of an install. Use it for platform packages built for
#               another os/cpu (a direct install fails EBADPLATFORM) and to poll
#               npm lag without downloading large tarballs.
#   <work-dir>  scratch directory; DELETED and recreated. Pass a path under the
#               session scratchpad, never a fixed /tmp name. An existing directory
#               is deleted only if this script made it (it carries a marker file).
#
# Why isolated npm config: npm reads ~/.npmrc, the project .npmrc above the
# current directory, the global npmrc and npm_config_* variables, any of which can
# carry the user's auth token. With the token in scope a private package installs
# fine and the check passes for the wrong reason. Every npm call therefore runs
# with HOME, --prefix and --userconfig pointed at the work dir's bare registry-only
# .npmrc, --globalconfig at an empty file there, and every npm_config_* variable
# removed from its environment (including per-registry ones such as
# npm_config_//registry.npmjs.org/:_authToken, which `unset` cannot name), so it is
# genuinely unauthenticated. Other variables, such as proxy settings, are kept.
#
# npm answers an unauthenticated request for a restricted package with 404, so
# MISSING can mean "not public" as well as "not published yet".
#
# Exit 0 = every package installed and its version matched.
# Exit 1 = at least one failed; the summary names which and why.
#
# This file is script-internal: chaining, redirects and $VAR expansion are fine
# here. The repo CLAUDE.md rules constrain the agent's own Bash calls, not the
# contents of a script it runs.

set -uo pipefail

MODE=install
if [ "${1:-}" = "--view" ]; then
  MODE=view
  shift
fi

if [ "$#" -lt 2 ]; then
  echo "usage: npm-public-check.sh [--view] <work-dir> <pkg>@<version> [<pkg>@<version> ...]" >&2
  exit 2
fi

WORK="$1"; shift
REGISTRY="https://registry.npmjs.org"

MARKER=".npm-public-check"

# Strip trailing slashes so the symlink test sees the link itself.
while [ "${#WORK}" -gt 1 ] && [ "${WORK%/}" != "$WORK" ]; do
  WORK="${WORK%/}"
done

case "$WORK" in
  /) echo "work-dir must not be /" >&2; exit 2 ;;
  /*) ;;
  *) echo "work-dir must be an absolute path: $WORK" >&2; exit 2 ;;
esac

# Never follow a symlink, and delete only a directory this script made.
if [ -L "$WORK" ]; then
  echo "work-dir is a symlink, refusing: $WORK" >&2
  exit 2
fi
if [ -e "$WORK" ] && [ ! -f "$WORK/$MARKER" ]; then
  echo "work-dir exists and was not made by this script, refusing: $WORK" >&2
  exit 2
fi

rm -rf "$WORK"
mkdir -p "$WORK"
: > "$WORK/$MARKER"
printf 'registry=%s/\n' "$REGISTRY" > "$WORK/.npmrc"
# npm refuses to load one file as both user and global config.
GLOBALRC="$WORK/global.npmrc"
: > "$GLOBALRC"

# npm_config_* variables override every config file, the user config path included.
# Some are not valid shell names (npm_config_//<registry>/:_authToken), so `unset`
# cannot remove them: drop them with `env -u` on each npm and node call instead.
CLEAN_ENV=(env)
while IFS= read -r VAR; do
  case "$VAR" in
    [Nn][Pp][Mm]_[Cc][Oo][Nn][Ff][Ii][Gg]_*) CLEAN_ENV+=(-u "$VAR") ;;
  esac
done < <(compgen -e)

failed=0
declare -a RESULTS=()

for SPEC in "$@"; do
  NAME="${SPEC%@*}"
  # a scoped name starts with @, so strip from the LAST @ only
  case "$SPEC" in
    @*) NAME="@${SPEC#@}"; NAME="${NAME%@*}" ;;
  esac
  WANT="${SPEC##*@}"

  DIR="$WORK/$(printf '%s' "$NAME" | tr '/@' '__')"
  mkdir -p "$DIR"
  printf 'registry=%s/\n' "$REGISTRY" > "$DIR/.npmrc"

  if [ "$MODE" = "view" ]; then
    if "${CLEAN_ENV[@]}" HOME="$DIR" npm view "$SPEC" version \
          --prefix "$DIR" \
          --registry "$REGISTRY" \
          --userconfig "$DIR/.npmrc" \
          --globalconfig "$GLOBALRC" >"$DIR/view.out" 2>"$DIR/install.log"; then
      GOT="$(tr -d '[:space:]' <"$DIR/view.out")"
      ok=0
    else
      ok=1
    fi
  else
    "${CLEAN_ENV[@]}" HOME="$DIR" npm install \
        --prefix "$DIR" \
        --registry "$REGISTRY" \
        --userconfig "$DIR/.npmrc" \
        --globalconfig "$GLOBALRC" \
        --ignore-scripts \
        --no-package-lock \
        "$SPEC" >"$DIR/install.log" 2>&1
    ok=$?
    if [ "$ok" -eq 0 ]; then
      GOT="$("${CLEAN_ENV[@]}" HOME="$DIR" node -e 'try{process.stdout.write(require(process.argv[1]).version)}catch(e){}' "$DIR/node_modules/$NAME/package.json" 2>/dev/null)"
    fi
  fi

  # npm view exits 0 with no output for a version that is not published.
  if [ "$ok" -eq 0 ] && [ "$MODE" = "view" ] && [ -z "$GOT" ]; then
    RESULTS+=("MISSING  $SPEC  (not published at this version, or not public; see $DIR/install.log)")
    failed=1
  elif [ "$ok" -eq 0 ]; then
    if [ "$GOT" = "$WANT" ]; then
      RESULTS+=("OK       $SPEC  ($MODE $GOT)")
    else
      RESULTS+=("MISMATCH $SPEC  ($MODE '${GOT:-none}', wanted $WANT)")
      failed=1
    fi
  else
    if grep -qE '\b(401|403|E401|E403)\b' "$DIR/install.log" 2>/dev/null; then
      RESULTS+=("PRIVATE  $SPEC  (401/403 unauthenticated — package may not be public; see $DIR/install.log)")
    elif grep -qE '\b(404|E404)\b' "$DIR/install.log" 2>/dev/null; then
      RESULTS+=("MISSING  $SPEC  (404 — not published at this version, or not public; see $DIR/install.log)")
    else
      RESULTS+=("FAILED   $SPEC  (see $DIR/install.log)")
    fi
    failed=1
  fi
done

echo "npm public-access check — unauthenticated $MODE, isolated HOME"
echo "registry: $REGISTRY"
echo "work dir: $WORK"
echo
for LINE in "${RESULTS[@]}"; do
  echo "  $LINE"
done
echo

if [ "$failed" -eq 0 ]; then
  echo "all packages are publicly installable"
else
  echo "at least one package is NOT publicly installable — see above"
fi
exit "$failed"
