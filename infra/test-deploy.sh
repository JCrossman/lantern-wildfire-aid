#!/usr/bin/env bash
# Exercises build packaging with real Git/tar and a stub Azure CLI; never contacts Azure.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/lantern-build-test.XXXXXXXX")
trap 'find "$work" -depth -delete' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
real_git=$(command -v git)
mkdir -p "$work/bin" "$work/tmp" "$work/repo/infra" "$work/repo/app" "$work/repo/ui-kit" "$work/repo/story/data"
cp "$root/infra/deploy.sh" "$root/infra/secrets.sh" "$work/repo/infra/"
printf 'FROM scratch\n' >"$work/repo/app/Dockerfile"
printf 'committed service\n' >"$work/repo/app/content"
printf 'committed kit\n' >"$work/repo/ui-kit/content"
printf '[]\n' >"$work/repo/story/data/households.json"
printf 'not in the build allowlist\n' >"$work/repo/outside"
git -C "$work/repo" init -q
git -C "$work/repo" config user.name "Deployment test"
git -C "$work/repo" config user.email "deployment-test@example.invalid"
git -C "$work/repo" add .
git -C "$work/repo" commit -qm "Build fixture" -m "Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>"
ref=$(git -C "$work/repo" rev-parse HEAD)
printf 'uncommitted service\n' >"$work/repo/app/content"
printf 'LOCAL_ONLY=not-uploaded\n' >"$work/repo/app/.env"

cat >"$work/bin/git" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == archive ]]; then
  [[ ${FAIL_ARCHIVE:-0} == 0 ]] || exit 73
  for arg in "$@"; do
    case "$arg" in --output|--output=*) exec "$REAL_GIT" "$@" ;; esac
  done
  "$REAL_GIT" "$@"
  # Extra valid tar padding makes an early-closing extractor reliably break the writer's pipe.
  sleep 0.1
  dd if=/dev/zero bs=1024 count=1024 2>/dev/null
else
  exec "$REAL_GIT" "$@"
fi
STUB
cat >"$work/bin/az" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  "acr list "*) echo stubregistry ;;
  "acr show "*) echo stubregistry.invalid ;;
  "containerapp show "*"properties.environmentId"*) echo /environments/cae-poc-factory ;;
  "containerapp show "*"properties.configuration.ingress.fqdn"*) echo lantern-app.example.invalid ;;
  "acr build "*)
    context=""
    for arg in "$@"; do
      if [[ -d "$arg" ]]; then context=$arg; fi
    done
    [[ -n "$context" ]]
    [[ $(cat "$context/content") == "committed service" ]]
    [[ $(cat "$context/ui-kit/content") == "committed kit" ]]
    [[ -f "$context/Dockerfile" && ! -e "$context/.env" && ! -e "$context/outside" ]]
    count=$(find "$context" -type f | wc -l)
    if [[ $EXPECT_SEEDS == 1 ]]; then
      [[ $(cat "$context/story/data/households.json") == "[]" && $count -eq 4 ]]
    else
      [[ ! -e "$context/story/data/households.json" && $count -eq 3 ]]
    fi
    echo "$context" >"$STUB/built"
    ;;
  *) echo "Unexpected Azure call: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$work/bin/git" "$work/bin/az"

run() {
  local want=$1 got=0
  rm -f "$work/built"
  (umask 022
    PATH="$work/bin:$PATH" STUB="$work" REAL_GIT="$real_git" TMPDIR="$work/tmp" \
      AZURE_SUBSCRIPTION_ID=stub LANTERN_BUILD_ONLY=1 LANTERN_REF="$ref" \
      LANTERN_ENVIRONMENT=cae-poc-factory EXPECT_SEEDS="$seeds" FAIL_ARCHIVE="${FAIL_ARCHIVE:-0}" \
      bash "$work/repo/infra/deploy.sh" app
  ) >"$work/out" 2>&1 || got=$?
  [[ $got == "$want" ]] || fail "expected exit $want, got $got: $(cat "$work/out")"
  [[ -z $(find "$work/tmp" -mindepth 1 -print -quit) ]] || fail "temporary packaging files were not cleaned"
}

seeds=1
run 0
[[ -s "$work/built" ]] || fail "build was not reached"
echo "committed allowlist and early-closing tar checks passed"

git -C "$work/repo" rm -q story/data/households.json
git -C "$work/repo" commit -qm "Fixture without optional seeds" -m "Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>"
ref=$(git -C "$work/repo" rev-parse HEAD)
seeds=0
run 0
[[ -s "$work/built" ]] || fail "build without seeds was not reached"
echo "optional seed directory check passed"

FAIL_ARCHIVE=1 run 73
[[ ! -e "$work/built" ]] || fail "failed archive reached the build"
echo "archive failure and cleanup checks passed"
