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
# genuinely unauthenticated. That drops npm's own proxy and CA settings too
# (npm_config_proxy, npm_config_https_proxy, npm_config_cafile); other variables,
# such as HTTPS_PROXY and NODE_EXTRA_CA_CERTS, are kept.
#
# npm answers an unauthenticated request for a restricted package with 404, so
# MISSING can mean "not public" as well as "not published yet".
#
# Exit 0 = every package installed and its version matched; in install mode, every
#          @qvac optional dependency named for this host's <platform>-<arch> installed too.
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
# The names come from the process environment as node sees it, not from bash's
# variable table: bash 5 keeps invalid names out of `compgen -e` but still exports them.
NAMES="$WORK/env-names"
if ! node -e 'for (const k of Object.keys(process.env)) if (/^npm_config_/i.test(k)) process.stdout.write(k + "\0")' >"$NAMES"; then
  echo "node failed listing npm_config_* variables; refusing to run unisolated" >&2
  exit 2
fi
CLEAN_ENV=(env)
while IFS= read -r -d '' VAR; do
  CLEAN_ENV+=(-u "$VAR")
done <"$NAMES"

failed=0
declare -a RESULTS=()

for SPEC in "$@"; do
  NAME="${SPEC%@*}"
  # a scoped name starts with @, so strip from the LAST @ only
  case "$SPEC" in
    @*) NAME="@${SPEC#@}"; NAME="${NAME%@*}" ;;
  esac
  WANT="${SPEC##*@}"
  GOT=""
  NOHOST=""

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
      # npm succeeds when an optional dependency fails to install, so a missing
      # host platform package (@qvac/fabric-<platform>-<arch>, declared by fabric
      # and by its consumers) would otherwise pass.
      NOHOST="$(node -e '
        const fs = require("fs"), path = require("path")
        const root = path.join(process.argv[1], "node_modules"), suffix = `-${process.platform}-${process.arch}`
        let names = []
        try { names = fs.readdirSync(path.join(root, "@qvac")) } catch {}
        const missing = []
        for (const n of names) {
          const dir = path.join(root, "@qvac", n)
          let pj
          try { pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) } catch { continue }
          for (const dep of Object.keys(pj.optionalDependencies || {})) {
            if (!dep.endsWith(suffix)) continue
            const found = [path.join(dir, "node_modules", dep), path.join(root, dep)]
              .some((d) => fs.existsSync(path.join(d, "package.json")))
            if (!found) missing.push(`${pj.name} -> ${dep}`)
          }
        }
        process.stdout.write(missing.join(", "))
      ' "$DIR")"
    fi
  fi

  # npm 11 exits 1 with E404 for a version that is not published (handled below);
  # older npm exited 0 with no output.
  if [ "$ok" -eq 0 ] && [ "$MODE" = "view" ] && [ -z "$GOT" ]; then
    RESULTS+=("MISSING  $SPEC  (not published at this version, or not public; see $DIR/install.log)")
    failed=1
  elif [ "$ok" -eq 0 ]; then
    if [ "$MODE" = "install" ] && [ -n "$NOHOST" ]; then
      RESULTS+=("MISSING-HOST $SPEC  (installed $GOT without this host's platform package: $NOHOST; see $DIR/install.log)")
      failed=1
    elif [ "$GOT" = "$WANT" ]; then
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
