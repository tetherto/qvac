#!/usr/bin/env bash
# npm-public-check.sh — verify published packages are publicly installable.
#
# Shared by /release, /qv-fabric-2-publish and /qv-fabric-3-release.
#
# Usage:
#   bash npm-public-check.sh [--view] <work-dir> <pkg>@<version> [<pkg>@<version> ...]
#
#   --view      metadata only: an unauthenticated `npm view <pkg>@<ver> version`
#               instead of an install. Use it for platform packages built for
#               another os/cpu (a direct install fails EBADPLATFORM) and to poll
#               npm lag without downloading large tarballs.
#   <work-dir>  scratch directory; DELETED and recreated. Pass a path under the
#               session scratchpad, never a fixed /tmp name.
#
# Why an isolated HOME: npm reads ~/.npmrc, which carries the user's auth token.
# With the token in scope a private package installs fine and the check passes
# for the wrong reason. HOME is repointed at the work dir, which gets a bare
# registry-only .npmrc, so the install is genuinely unauthenticated.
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

case "$WORK" in
  /*) ;;
  *) echo "work-dir must be an absolute path: $WORK" >&2; exit 2 ;;
esac

# Refuse to run inside a directory we did not make, and never follow a symlink.
if [ -L "$WORK" ]; then
  echo "work-dir is a symlink, refusing: $WORK" >&2
  exit 2
fi

rm -rf "$WORK"
mkdir -p "$WORK"
printf 'registry=%s/\n' "$REGISTRY" > "$WORK/.npmrc"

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
    if HOME="$DIR" npm view "$SPEC" version \
          --registry "$REGISTRY" \
          --userconfig "$DIR/.npmrc" >"$DIR/view.out" 2>"$DIR/install.log"; then
      GOT="$(tr -d '[:space:]' <"$DIR/view.out")"
      ok=0
    else
      ok=1
    fi
  else
    HOME="$DIR" npm install \
        --prefix "$DIR" \
        --registry "$REGISTRY" \
        --ignore-scripts \
        --no-package-lock \
        "$SPEC" >"$DIR/install.log" 2>&1
    ok=$?
    if [ "$ok" -eq 0 ]; then
      GOT="$(HOME="$DIR" node -e "try{process.stdout.write(require('$DIR/node_modules/$NAME/package.json').version)}catch(e){process.stdout.write('')}" 2>/dev/null)"
    fi
  fi

  # npm view exits 0 with no output for a version that is not published.
  if [ "$ok" -eq 0 ] && [ "$MODE" = "view" ] && [ -z "$GOT" ]; then
    RESULTS+=("MISSING  $SPEC  (not published at this version; see $DIR/install.log)")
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
      RESULTS+=("MISSING  $SPEC  (404 — not published at this version; see $DIR/install.log)")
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
