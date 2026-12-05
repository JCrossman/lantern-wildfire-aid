#!/usr/bin/env bash
# Lossless lantern-pass rollout. A file-based release keeps holder state only on the running replica
# (/srv/pass/.data/pass.json and wallet-registrations.json), so a new revision must
# start from an exact, hash-verified copy. Only hashes and counts are printed.
#
# Moving to PostgreSQL uses the same steps: the candidate gets DATABASE_URL (secret pass-database-url, from
# PASS_DATABASE_URL), imports the restored file pair once into an unwritten database, and never writes files.
# stage, verify and promote then also check the database document against the snapshot, byte for byte, and that
# nothing has written to it since the import (infra/pass-db-check.mts; needs network access to the server).
# LANTERN_NO_DATABASE=1 stages a file-based release instead.
#
# Once the serving revision reads DATABASE_URL, the database is the only source of truth and there are no files
# to move: snapshot records the Pass document's version and hash (db-state.json), stage requires disarmed restore
# secrets, and stage, verify and promote check the document has not changed since (pass-db-check.mts same).
# Both revisions share the database, so returning traffic to the incumbent loses nothing.
#
#   infra/pass-lossless.sh status
#   infra/pass-lossless.sh prepare            # Multiple revision mode, traffic pinned to the serving revision
#   infra/pass-lossless.sh snapshot           # private copy of the serving revision's state, hash-bracketed
#                                             # (database incumbent: its document's version and hash)
#   infra/pass-lossless.sh arm                # snapshot -> two Lantern-only restore secrets
#   infra/pass-lossless.sh stage IMAGE        # candidate revision at 0% traffic, restores from the secrets
#   infra/pass-lossless.sh verify             # candidate and incumbent hashes equal the snapshot
#   infra/pass-lossless.sh restage            # restart candidate after a fresh snapshot + arm
#   LANTERN_PAUSE_CONFIRMED=yes infra/pass-lossless.sh promote
#   infra/pass-lossless.sh release            # deactivate every revision except the promoted one (ends rollback)
#   infra/pass-lossless.sh disarm             # replace restore secrets: a later restart fails closed, or with a
#                                             # database loads it without importing
#
# Requires LANTERN_PRIVATE_DIR outside the repository. Never commit or share its contents.
set -euo pipefail

group=rg-lantern-hackathon
app=lantern-pass
port=4002
dir=/srv/pass/.data
files=(pass.json wallet-registrations.json)
subscription=${AZURE_SUBSCRIPTION_ID:-$(az account show --query id -o tsv)}
azl() { az "$@" --subscription "$subscription" --only-show-errors; }
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
source "$root/infra/secrets.sh"
private=${LANTERN_PRIVATE_DIR:?Set LANTERN_PRIVATE_DIR to a private directory outside the repository}
umask 077
mkdir -p "$private"
chmod 700 "$private"
case "$(cd "$private" && pwd -P)/" in "$(cd "$root" && pwd -P)/"*) echo "LANTERN_PRIVATE_DIR must be outside the repository." >&2; exit 1 ;; esac
die() { echo "ABORT: $*" >&2; exit 1; }
short() { awk '{print substr($1,1,12), $2}'; }

api=2024-03-01
to=$(command -v timeout || command -v gtimeout || true)
# az containerapp exec needs a terminal, is rate limited, and splits --command on spaces (no quoting), so commands stay simple.
rexec() {
  if script --version >/dev/null 2>&1; then
    ${to:+$to 90} script -qec "az containerapp exec --subscription $subscription -g $group -n $app --revision $1 --command '$2'" /dev/null < <(sleep 60) 2>/dev/null | tr -d '\r' || true
  else
    ${to:+$to 90} script -q /dev/null az containerapp exec --subscription "$subscription" -g "$group" -n "$app" --revision "$1" --command "$2" < <(sleep 60) 2>/dev/null | tr -d '\r' || true
  fi
}
# Prints "<sha256> <file>" for both state files on a revision, or fails.
hashes() {
  local out="" try
  for try in 1 2 3; do
    out=$(rexec "$1" "sha256sum $dir/${files[0]} $dir/${files[1]}" | sed -nE "s#^([0-9a-f]{64})  $dir/([a-z.-]+)\$#\\1 \\2#p")
    [[ -n "$out" && $(wc -l <<<"$out") -eq 2 ]] && break
    sleep $((try * 30))  # Container Apps throttles exec sessions (HTTP 429)
  done
  [[ -n "$out" && $(wc -l <<<"$out") -eq 2 ]] || die "could not read state hashes on $1"
  echo "$out"
}
# Retries a check whose exec may be throttled; succeeds only if the output contains $3.
rcheck() {
  local out try
  for try in 1 2 3; do
    out=$(rexec "$1" "$2"); [[ "$out" == *"$3"* ]] && return 0
    sleep $((try * 30))
  done
  return 1
}
expected() { [[ -s "$private/hashes.txt" ]] || die "no snapshot; run snapshot first"; cat "$private/hashes.txt"; }
# db_check unwritten|imported|record|same: compare the Pass database with the private snapshot (prints counts and short hashes only).
db_check() {
  local url
  url=$(lantern_secret_value PASS_DATABASE_URL) || return 1
  [[ -n "$url" ]] || die "set PASS_DATABASE_URL (environment or LANTERN_SECRETS_FILE) to check the Pass database"
  DATABASE_URL="$url" "$root/app/node_modules/.bin/tsx" "$root/infra/pass-db-check.mts" "$1" "$private"
}
# The database-only restart path: both restore secrets hold "disarmed:" (checked without printing values).
disarmed() {
  azl containerapp secret list -g "$group" -n "$app" --show-values -o json |
    node -e 'const s=Object.fromEntries(JSON.parse(require("fs").readFileSync(0)).map(x=>[x.name,x.value]));process.exit(s["pass-restore-state"]==="disarmed:"&&s["pass-restore-wallet"]==="disarmed:"?0:1)'
}
recorded() { [[ -s "$private/db-state.json" ]] || die "no database record; run snapshot first"; }
uses_db() { [[ $(azl containerapp revision show -g "$group" -n "$app" --revision "$1" --query "length(properties.template.containers[0].env[?name=='DATABASE_URL'])" -o tsv) == 1 ]]; }
mode() { azl containerapp show -g "$group" -n "$app" --query properties.configuration.activeRevisionsMode -o tsv; }
traffic() { azl containerapp ingress traffic show -g "$group" -n "$app" -o json; }
incumbent() {
  traffic | node -e 'const t=JSON.parse(require("fs").readFileSync(0));const live=t.filter(x=>x.weight>0);if(live.length!==1||!live[0].revisionName||live[0].weight!==100||t.some(x=>x.latestRevision&&x.weight>0))process.exit(1);console.log(live[0].revisionName)' ||
    die "traffic is not pinned 100% to one named revision; run prepare"
}
candidate() { [[ -s "$private/candidate.txt" ]] || die "no staged candidate"; cat "$private/candidate.txt"; }
replicas() { azl containerapp replica list -g "$group" -n "$app" --revision "$1" --query '[].name' -o tsv | sort | tr '\n' ' '; }
running() { azl containerapp revision show -g "$group" -n "$app" --revision "$1" --query '[properties.active,properties.runningState,properties.replicas]' -o tsv | tr '\t\n' '  ' | tr '[:upper:]' '[:lower:]' | sed 's/ *$//'; }

cmd=${1:-status}
case "$cmd" in
status)
  echo "mode: $(mode)"
  traffic | node -e 'for (const t of JSON.parse(require("fs").readFileSync(0))) console.log("traffic:", t.revisionName ?? "latest", t.weight)'
  azl containerapp revision list -g "$group" -n "$app" --query '[?properties.active].[name,properties.runningState,properties.replicas]' -o tsv
  ;;
prepare)
  if [[ $(mode) == Single ]]; then
    serving=$(azl containerapp show -g "$group" -n "$app" --query properties.latestReadyRevisionName -o tsv)
    before=$(replicas "$serving")
    azl containerapp revision set-mode -g "$group" -n "$app" --mode multiple -o none
    azl containerapp ingress traffic set -g "$group" -n "$app" --revision-weight "$serving=100" -o none
    [[ $(incumbent) == "$serving" ]] || die "traffic was not pinned to $serving"
    after=$(replicas "$serving")
    [[ "$before" == "$after" ]] || die "serving replica changed during prepare ($before -> $after)"
    echo "Multiple mode; 100% pinned to $serving; replica unchanged."
  else
    echo "Already Multiple; serving revision $(incumbent)."
  fi
  ;;
snapshot)
  inc=$(incumbent)
  if uses_db "$inc"; then
    db_check record || die "could not record the Pass database"
    echo "Recorded the database $inc serves from; it is the source of truth, so no files are copied."
    exit 0
  fi
  h1=$(hashes "$inc")
  for f in "${files[@]}"; do
    rexec "$inc" "base64 $dir/$f" | grep -E '^[A-Za-z0-9+/=]+$' | base64 -d > "$private/$f.new"
  done
  h2=$(hashes "$inc")
  [[ "$h1" == "$h2" ]] || die "state changed during the snapshot; writes are not paused"
  local_h=$(cd "$private" && for f in "${files[@]}"; do printf '%s %s\n' "$(shasum -a 256 "$f.new" | cut -d' ' -f1)" "$f"; done)
  [[ "$local_h" == "$h1" ]] || die "private copy does not match the replica"
  for f in "${files[@]}"; do mv "$private/$f.new" "$private/$f"; done
  echo "$h1" > "$private/hashes.txt"
  echo "Snapshot of $inc:"; short < "$private/hashes.txt"
  node -e 'const fs=require("fs"),d=process.argv[1],p=JSON.parse(fs.readFileSync(d+"/pass.json")),r=JSON.parse(fs.readFileSync(d+"/wallet-registrations.json")),n=v=>Array.isArray(v)?v.length:Object.keys(v||{}).length;
    console.log("counts: households",n(p.households),"passes",n(p.passes),"pins",n(p.pins),"claims",n(p.claims),"wallet passes",n(r.devices),"wallet devices",Object.values(r.devices||{}).reduce((a,v)=>a+n(v),0))' "$private" || echo "counts: unavailable"
  ;;
arm|disarm)
  [[ $(mode) == Multiple ]] || die "run prepare first; a secret change in Single mode could replace the serving revision"
  inc=$(incumbent)
  [[ "$cmd" == arm ]] && uses_db "$inc" && die "$inc serves from the database; a database release needs the restore secrets disarmed, not armed"
  before=$(replicas "$inc")
  if [[ "$cmd" == arm ]]; then
    expected >/dev/null
    while read -r sum f; do
      printf '%s:%s' "$sum" "$(gzip -n -9 -c "$private/$f" | base64 | tr -d '\n')" > "$private/$f.secret"
    done < "$private/hashes.txt"
  else
    for f in "${files[@]}"; do printf 'disarmed:' > "$private/$f.secret"; done
  fi
  # Set both values in-process so they never appear in a local process list.
  lantern_az_run "$subscription" "$group" "$app" "$private" <<'PY' || die "could not set the restore secrets"
import os, sys
from azure.cli.core import get_default_cli
sub, group, app, d = sys.argv[1:5]
secrets = [n + "=" + open(os.path.join(d, f + ".secret")).read() for n, f in (("pass-restore-state", "pass.json"), ("pass-restore-wallet", "wallet-registrations.json"))]
sys.exit(get_default_cli().invoke(["containerapp", "secret", "set", "-g", group, "-n", app, "--subscription", sub, "--only-show-errors", "-o", "none", "--secrets", *secrets]))
PY
  # Confirm the stored values byte-for-byte without printing them.
  azl containerapp secret list -g "$group" -n "$app" --show-values -o json | node -e '
    const fs=require("fs"),d=process.argv[1],s=Object.fromEntries(JSON.parse(fs.readFileSync(0)).map(x=>[x.name,x.value]));
    const ok=[["pass-restore-state","pass.json"],["pass-restore-wallet","wallet-registrations.json"]].every(([n,f])=>s[n]===fs.readFileSync(d+"/"+f+".secret","utf8"));
    process.exit(ok?0:1)' "$private" || { rm -f "$private"/*.secret; die "stored restore secrets do not match"; }
  rm -f "$private"/*.secret
  [[ $(incumbent) == "$inc" && $(replicas "$inc") == "$before" ]] || die "serving revision or replica changed while setting secrets"
  echo "Restore secrets ${cmd}ed and confirmed (values not shown); $inc untouched."
  ;;
stage)
  image=${2:?Usage: stage IMAGE}
  [[ $(mode) == Multiple ]] || die "run prepare first"
  inc=$(incumbent)
  dbinc=0; uses_db "$inc" && dbinc=1
  if [[ "$dbinc" == 1 ]]; then
    recorded
    [[ "${LANTERN_NO_DATABASE:-0}" != 1 ]] || die "$inc serves from the database; a file-based candidate would start without its records"
    disarmed || die "the restore secrets must both be disarmed for a database release; run disarm"
  else
    expected >/dev/null
    azl containerapp secret list -g "$group" -n "$app" --query '[].name' -o tsv | grep -qx pass-restore-state || die "run arm first"
  fi
  # Releases with passcodes refuse to start without one. Multiple mode: storing it leaves the incumbent alone.
  # LANTERN_NO_DESK_PASSCODE=1 is only for releases that still use one-click simulated desk sign-in.
  no_desk=${LANTERN_NO_DESK_PASSCODE:-0}
  if [[ "$no_desk" == 1 ]]; then echo "No desk passcode set or referenced (one-click desk sign-in release)."
  else lantern_ensure_passcodes pass "$group" "$app" apply || die "desk passcode unavailable"; fi
  before=$(replicas "$inc")
  lantern_ensure_gate "$group" "$app" apply || die "access gate secrets unavailable"
  gate_env=$(lantern_gate_env "$group") || die "could not read the public origins for the access gate"
  no_db=${LANTERN_NO_DATABASE:-0}
  if [[ "$no_db" == 1 ]]; then echo "No database (file-based release)."
  else
    lantern_ensure_database pass "$group" "$app" apply || die "Pass database URL unavailable"
    if [[ "$dbinc" == 1 ]]; then db_check same || die "the Pass database changed since the snapshot; writes are not paused"
    else db_check unwritten || die "the Pass database would not import this snapshot"; fi
  fi
  [[ $(incumbent) == "$inc" && $(replicas "$inc") == "$before" ]] || die "serving revision or replica changed while setting secrets"
  suffix="c$(sed -E 's#.*:([0-9a-f]{7}).*#\1#' <<<"$image")-$(openssl rand -hex 5)"
  read -r -d '' boot <<'SH' || true
set -eu
umask 077
d=/srv/pass/.data
mkdir -p "$d"
restore() {
  if [ -e "$d/$2" ]; then return 0; fi
  # With a database the files are only a one-time import; once disarmed, start from the database alone.
  if [ -n "${DATABASE_URL:-}" ] && [ "$1" = "disarmed:" ]; then return 0; fi
  sum=${1%%:*}
  printf '%s' "${1#*:}" | base64 -d > "$d/.$2.gz"
  gzip -dc "$d/.$2.gz" > "$d/.$2.tmp"
  rm -f "$d/.$2.gz"
  echo "$sum  $d/.$2.tmp" | sha256sum -c -s
  mv "$d/.$2.tmp" "$d/$2"
}
restore "${LANTERN_RESTORE_STATE:?}" pass.json
restore "${LANTERN_RESTORE_WALLET:?}" wallet-registrations.json
unset LANTERN_RESTORE_STATE LANTERN_RESTORE_WALLET
echo "lantern-pass: verified state restored${DATABASE_URL:+ (or held in the database)}"
exec npm start
SH
  body="$private/template.json"
  id=$(azl containerapp show -g "$group" -n "$app" --query id -o tsv)
  azl rest --method get --url "https://management.azure.com$id?api-version=$api" |
    IMAGE="$image" SUFFIX="$suffix" BOOT="$boot" NO_DESK="$no_desk" NO_DB="$no_db" GATE_ENV="$gate_env" node -e '
      const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, strip(x)])) : v;
      const t = strip(JSON.parse(require("fs").readFileSync(0)).properties.template); const c = t.containers[0];
      c.image = process.env.IMAGE; c.command = ["/bin/sh"]; c.args = ["-c", process.env.BOOT];
      const gate = process.env.GATE_ENV.split("\n").filter(Boolean).map(l => { const i = l.indexOf("="), name = l.slice(0, i), v = l.slice(i + 1); return v.startsWith("secretref:") ? { name, secretRef: v.slice(10) } : { name, value: v }; });
      c.env = (c.env || []).filter(e => !e.name.startsWith("LANTERN_RESTORE_") && e.name !== "DESK_PASSCODE" && e.name !== "DATABASE_URL" && !gate.some(g => g.name === e.name));
      c.env.push(...gate);
      if (process.env.NO_DESK !== "1") c.env.push({ name: "DESK_PASSCODE", secretRef: "desk-passcode" });
      if (process.env.NO_DB !== "1") c.env.push({ name: "DATABASE_URL", secretRef: "pass-database-url" });
      c.env.push({ name: "LANTERN_RESTORE_STATE", secretRef: "pass-restore-state" }, { name: "LANTERN_RESTORE_WALLET", secretRef: "pass-restore-wallet" });
      t.revisionSuffix = process.env.SUFFIX;
      process.stdout.write(JSON.stringify({ properties: { template: t } }));' > "$body"
  azl rest --method patch --url "https://management.azure.com$id?api-version=$api" --body "@$body" -o none
  rm -f "$body"
  cand="$app--$suffix"
  echo "$cand" > "$private/candidate.txt"
  [[ $(incumbent) == "$inc" ]] || die "traffic moved off $inc"
  for _ in {1..60}; do
    state=$(running "$cand" || true)
    [[ "$state" == "true running 1" || "$state" == "true runningatmaxscale 1" ]] && break
    sleep 5
  done
  echo "Candidate $cand: ${state:-unknown}; traffic still 100% on $inc."
  ;;
verify)
  inc=$(incumbent); cand=$(candidate)
  dbinc=0; uses_db "$inc" && dbinc=1
  db=0; uses_db "$cand" && db=1
  if [[ "$dbinc" == 1 ]]; then
    recorded
    [[ "$db" == 1 ]] || die "candidate has no DATABASE_URL"
    disarmed || die "the restore secrets are no longer disarmed"
  else
    exp=$(expected)
    c=$(hashes "$cand"); i=$(hashes "$inc")
    echo "snapshot:";  short <<<"$exp"
    echo "candidate:"; short <<<"$c"
    echo "incumbent:"; short <<<"$i"
    [[ "$c" == "$exp" ]] || die "candidate state differs from the snapshot"
  fi
  healthy='"ok":true'; [[ "$db" == 1 ]] && healthy='"ok":true,"service":"lantern-pass","storage":"postgres"'
  rcheck "$cand" "wget -qO- http://127.0.0.1:$port/healthz" "$healthy" || die "candidate healthz failed (expected $healthy)"
  rcheck "$cand" "wget -qO- http://127.0.0.1:$port/api/wallet/availability" '"apple":true' || die "candidate Apple Wallet unavailable"
  canonical=$(azl containerapp show -g "$group" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)
  # Behind the access gate an unauthorised visit to the main host is sent to the app hub to enter the token.
  gated=$(azl containerapp revision show -g "$group" -n "$app" --revision "$cand" --query "length(properties.template.containers[0].env[?name=='LANTERN_ACCESS_TOKEN'])" -o tsv)
  marker='<html' behind=""; [[ "$gated" == 1 ]] && marker='/__lantern/access?return=' behind=" behind the access gate"
  rcheck "$cand" "wget -qO- --header=Host:$canonical http://127.0.0.1:$port/" "$marker" || die "candidate does not serve the canonical host$behind"
  fqdn=$(azl containerapp revision show -g "$group" -n "$app" --revision "$cand" --query properties.fqdn -o tsv)
  guard=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$fqdn/")
  write=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST -H 'Content-Type: application/json' -d '{}' "https://$fqdn/api/internal/activity")
  health=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$fqdn/healthz")
  [[ "$guard" == 421 && "$write" == 421 && "$health" == 200 ]] || die "candidate revision hostname is not blocked (/ $guard, write $write, healthz $health)"
  if [[ "$dbinc" == 1 ]]; then
    db_check same || die "the Pass database changed since the snapshot; writes are not paused"
    echo "Candidate healthy on postgres, apple:true, serves the canonical host$behind; its revision hostname returns / $guard, write $write, healthz $health."
    echo "Database unchanged since the snapshot: promote can proceed under a pause."
    exit 0
  fi
  [[ $(hashes "$cand") == "$exp" ]] || die "candidate state changed during verification"
  if [[ "$db" == 1 ]]; then db_check imported || die "candidate database differs from the snapshot or has writes since its import"; fi
  echo "Candidate healthy, apple:true, serves the canonical host$behind; its revision hostname returns / $guard, write $write, healthz $health."
  if [[ "$i" == "$exp" ]]; then echo "Incumbent unchanged since snapshot: promote can proceed under a pause."
  else echo "Incumbent has newer writes: under a pause run snapshot, arm, restage, verify."; fi
  ;;
restage)
  cand=$(candidate)
  azl containerapp revision restart -g "$group" -n "$app" --revision "$cand" -o none
  sleep 20
  for _ in {1..60}; do state=$(running "$cand" || true); [[ "$state" == "true running 1" || "$state" == "true runningatmaxscale 1" ]] && break; sleep 5; done
  echo "Candidate $cand restarted: ${state:-unknown}. Run verify."
  ;;
promote)
  [[ "${LANTERN_PAUSE_CONFIRMED:-}" == yes ]] || die "set LANTERN_PAUSE_CONFIRMED=yes only after the coordinator confirms every Pass, Pay, desk and Wallet writer is paused"
  inc=$(incumbent); cand=$(candidate)
  canonical=$(azl containerapp show -g "$group" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)
  if uses_db "$inc"; then
    recorded
    uses_db "$cand" || die "candidate has no DATABASE_URL"
    db_check same || die "the Pass database changed since the snapshot; re-run snapshot and verify under the pause"
    azl containerapp ingress traffic set -g "$group" -n "$app" --revision-weight "$cand=100" "$inc=0" -o none
    echo "Traffic switched to $cand at $(date -u +%H:%M:%SZ); draining 45 s."
    sleep 45
    db_check same || die "the Pass database has writes since the snapshot, so the pause was not held. Both revisions share the database, so none were lost; operator decision required."
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$canonical/")
    [[ "$code" == 200 ]] || die "canonical host returned $code after the switch; both revisions share the database, so traffic can be returned to $inc"
    echo "Promoted. Database unchanged through the drain; canonical host 200. $inc stays active at 0% until released."
    echo "Both revisions share the database: returning traffic to $inc keeps every write. Once satisfied, run release."
    exit 0
  fi
  exp=$(expected)
  [[ $(hashes "$inc") == "$exp" ]] || die "incumbent changed since the snapshot; re-snapshot, arm, restage, verify"
  [[ $(hashes "$cand") == "$exp" ]] || die "candidate state differs from the snapshot"
  db=0; uses_db "$cand" && db=1
  if [[ "$db" == 1 ]]; then db_check imported || die "candidate database differs from the snapshot or has writes since its import"; fi
  azl containerapp ingress traffic set -g "$group" -n "$app" --revision-weight "$cand=100" "$inc=0" -o none
  echo "Traffic switched to $cand at $(date -u +%H:%M:%SZ); draining 45 s."
  sleep 45
  post_inc=$(hashes "$inc"); post_cand=$(hashes "$cand")
  [[ "$post_inc" == "$exp" ]] || die "a write reached $inc after the final check; it is not on the candidate. Keep the pause; operator decision required (no automatic rollback)."
  if [[ "$db" == 1 ]]; then db_check imported || die "candidate database already has new writes; the pause was not held"
  else [[ "$post_cand" == "$exp" ]] || die "candidate already has new writes; the pause was not held"; fi
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$canonical/")
  [[ "$code" == 200 ]] || die "canonical host returned $code after the switch; candidate is still unwritten, so traffic can be returned to $inc"
  echo "Promoted. Incumbent and candidate both equal the snapshot after drain; canonical host 200. $inc stays active at 0% until released."
  echo "Old revisions still answer on their own addresses with their old sign-in rules. Once satisfied, run release."
  if [[ "$db" == 1 ]]; then echo "Returning traffic to $inc after writes reach the database would drop those writes; release ends that option."; fi
  ;;
release)
  inc=$(incumbent); cand=$(candidate)
  [[ "$inc" == "$cand" ]] || die "traffic is on $inc, not the promoted candidate $cand; promote first"
  others=$(azl containerapp revision list -g "$group" -n "$app" --all --query '[?properties.active].name' -o tsv | grep -vx "$cand" || true)
  for old in $others; do
    azl containerapp revision deactivate -g "$group" -n "$app" --revision "$old" -o none
    echo "Deactivated $old."
  done
  left=$(azl containerapp revision list -g "$group" -n "$app" --all --query '[?properties.active].name' -o tsv)
  [[ "$left" == "$cand" ]] || die "other revisions are still active: $(tr '\n' ' ' <<<"$left")"
  echo "Only $cand is active."
  ;;
*) echo "Unknown command: $cmd" >&2; exit 2 ;;
esac
