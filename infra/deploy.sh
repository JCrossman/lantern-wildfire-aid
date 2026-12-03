#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in app|pass|pay) service=$1 ;; *) echo "Usage: infra/deploy.sh app|pass|pay" >&2; exit 2 ;; esac
[[ $# == 1 ]] || { echo "Expected exactly one service name." >&2; exit 2; }
build_only=${LANTERN_BUILD_ONLY:-0}
# Only for releases built from sources that predate configured passcodes and still use their built-in demo codes.
no_passcodes=${LANTERN_NO_PASSCODES:-0}
# Only for releases built from sources that predate durable storage and keep their state in memory.
no_database=${LANTERN_NO_DATABASE:-0}
ref=${LANTERN_REF:-HEAD}
if [[ "$service" == pass && "$build_only" != 1 && "${LANTERN_ALLOW_PASS_STATE_RESET:-0}" != 1 ]]; then
  echo "lantern-pass keeps holder passes, PINs and Wallet registrations on its running replica; a direct image update erases them." >&2
  echo "Build with LANTERN_BUILD_ONLY=1, then roll out with infra/pass-lossless.sh (see infra/README.md)." >&2
  exit 1
fi
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"
group=rg-lantern-hackathon
subscription=${AZURE_SUBSCRIPTION_ID:-$(az account show --query id -o tsv)}
azl() { az "$@" --subscription "$subscription" --only-show-errors; }
source "$root/infra/secrets.sh"
registry=$(azl acr list -g "$group" --query '[].name' -o tsv)
[[ "$registry" =~ ^[a-z0-9]+$ ]] || { echo "Expected exactly one registry in $group in your subscription." >&2; exit 1; }
login_server=$(azl acr show -g "$group" -n "$registry" --query loginServer -o tsv)
app=lantern-$service
expected_environment=${LANTERN_ENVIRONMENT:-cae-poc-factory}
if [[ "$service" == pass ]]; then expected_environment=${LANTERN_ENVIRONMENT:-cae-homeward}; fi
actual_environment=$(azl containerapp show -g "$group" -n "$app" --query properties.environmentId -o tsv)
[[ "${actual_environment##*/}" == "$expected_environment" ]] || { echo "Environment mismatch for $app (expected $expected_environment)." >&2; exit 1; }
fqdn=$(azl containerapp show -g "$group" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)
[[ -n "$fqdn" ]] || { echo "No ingress for $app." >&2; exit 1; }
ref=$(git rev-parse --verify "$ref^{commit}")
git cat-file -e "$ref:$service/Dockerfile" || { echo "Commit $service/Dockerfile before deploying." >&2; exit 1; }
if [[ "${LANTERN_REF:-HEAD}" == HEAD && -n $(git status --porcelain -- "$service" story/data ui-kit) ]]; then
  echo "Commit service, seed and kit changes before deploying; only committed files can be uploaded." >&2; exit 1
fi

# A new image refuses to start without its passcodes, access gate and database, so check for them before building.
if [[ "$build_only" != 1 ]]; then
  if [[ "$no_passcodes" != 1 ]]; then lantern_ensure_passcodes "$service" "$group" "$app" check; fi
  if [[ "$no_database" != 1 ]]; then lantern_ensure_database "$service" "$group" "$app" check; fi
  lantern_ensure_gate "$group" "$app" check
  gate_env=$(lantern_gate_env "$group")
fi

# Assemble an allowlisted build context; never upload the worktree or local signing material.
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/lantern-build.XXXXXXXX")
trap 'find "$build_dir" -depth -delete' EXIT
stage="$build_dir/context"
archive="$build_dir/source.tar"
mkdir "$stage"
# BSD tar can close a pipe before Git finishes writing padding, causing exit 141 under pipefail.
git archive --format=tar --output="$archive" "$ref:$service"
tar -xf "$archive" -C "$stage"
mkdir -p "$stage/story/data" "$stage/ui-kit"
git archive --format=tar --output="$archive" "$ref" ui-kit
tar -xf "$archive" -C "$stage"
if git cat-file -e "$ref:story/data" 2>/dev/null; then
  git archive --format=tar --output="$archive" "$ref" story/data
  tar -xf "$archive" -C "$stage"
fi
rm -f "$archive"
tag="$(git rev-parse --short=12 "$ref")-$(openssl rand -hex 3)"
image="$login_server/lantern/$service:$tag"
azl acr build -r "$registry" -t "lantern/$service:$tag" --platform linux/amd64 "$stage"
if [[ "$build_only" == 1 ]]; then printf 'Built %s (no revision created)\n' "$image"; exit 0; fi
env_vars=()
if [[ "$no_passcodes" != 1 ]]; then
  lantern_ensure_passcodes "$service" "$group" "$app" apply
  for name in $(lantern_passcode_names "$service"); do env_vars+=("$name=secretref:$(lantern_secret_name "$name")"); done
else
  echo "No passcodes set or referenced (release with built-in demo codes)."
fi
if [[ "$no_database" != 1 ]]; then
  lantern_ensure_database "$service" "$group" "$app" apply
  env_vars+=("$(lantern_database_env "$service")")
  # A durable ledger accepts only codes Lantern Pass verifies, never the offline demo fallback.
  if [[ "$service" == pay ]]; then env_vars+=(PASS_MOCK=off); fi
else
  echo "No database set or referenced (release that keeps its state in memory)."
fi
lantern_ensure_gate "$group" "$app" apply
while IFS= read -r line; do env_vars+=("$line"); done <<<"$gate_env"
revision=$(azl containerapp update -g "$group" -n "$app" --image "$image" --revision-suffix "r$tag" --set-env-vars "${env_vars[@]}" --query properties.latestRevisionName -o tsv)
[[ "$revision" == "$app--r$tag" ]] || { echo "Unexpected revision: $revision" >&2; exit 1; }
for _ in {1..60}; do
  ready=$(azl containerapp show -g "$group" -n "$app" --query properties.latestReadyRevisionName -o tsv)
  if [[ "$ready" == "$revision" ]] &&
     [[ $(curl -sS -o "$stage/health.json" -w '%{http_code}' --max-time 10 "https://$fqdn/healthz" || true) == 200 ]] &&
     node -e 'try { const h=JSON.parse(require("fs").readFileSync(process.argv[1]));
       const durable = process.argv[3] === "1" || ["durable", "postgres"].includes(h.storage) || h.dispatch_records === "postgres";
       process.exit(h.ok===true && h.service===process.argv[2] && h.placeholder!==true && durable ? 0 : 1); } catch { process.exit(1); }' "$stage/health.json" "$app" "$no_database"; then
    printf '%s is ready: https://%s\n' "$revision" "$fqdn"; exit 0
  fi
  sleep 3
done
echo "Health check timed out for $revision. Inspect this revision's Container Apps logs." >&2
exit 1
