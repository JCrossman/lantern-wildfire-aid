#!/usr/bin/env bash
# Checks the passcode and old-revision handling of the deployment scripts against a stub Azure CLI.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/lantern-test.XXXXXXXX")
trap 'find "$work" -depth -delete' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

source "$root/infra/secrets.sh"
subscription=stub
on_app=""
azl() { printf '%s\n' $on_app; }
lantern_az_run() { cat >/dev/null; echo "MERCHANT=${MERCHANT_PASSCODE:-} GOV=${GOV_PASSCODE:-}" >"$work/applied"; }
unset MERCHANT_PASSCODE GOV_PASSCODE DESK_PASSCODE COORDINATOR_PASSCODE LANTERN_SECRETS_FILE
# run EXPECTED_STATUS ACTION [secrets file lines...]
run() {
  local want=$1 action=$2 got=0; shift 2
  printf '%s\n' "$@" >"$work/file"
  rm -f "$work/applied"
  (LANTERN_SECRETS_FILE="$work/file"; lantern_ensure_passcodes pay group app "$action") >"$work/out" 2>&1 || got=1
  [[ $got == "$want" ]] || fail "expected status $want for: $* ($(cat "$work/out"))"
}
run 1 check '# nothing here'
run 0 apply 'MERCHANT_PASSCODE=cashier-value-1' $'  export GOV_PASSCODE=officer-value-1  \r'
[[ $(cat "$work/applied") == "MERCHANT=cashier-value-1 GOV=officer-value-1" ]] || fail "values not read as written"
run 1 check 'MERCHANT_PASSCODE="cashier-value-1"' 'GOV_PASSCODE=officer-value-1'
run 1 check 'MERCHANT_PASSCODE=short      ' 'GOV_PASSCODE=officer-value-1'
run 1 check "MERCHANT_PASSCODE=$(printf 'a%.0s' {1..129})" 'GOV_PASSCODE=officer-value-1'
on_app="merchant-passcode gov-passcode"
run 0 apply '# nothing here'
[[ ! -e "$work/applied" ]] || fail "stored secrets must be left alone"
grep -q "keeping the one stored" "$work/out" || fail "kept secrets must be reported"

# Access gate: the signing key needs 32 characters; the environment names the hub and all four origins.
gate() {
  local want=$1 got=0; shift
  printf '%s\n' "$@" >"$work/file"
  (LANTERN_SECRETS_FILE="$work/file"; lantern_ensure_gate group app check) >"$work/out" 2>&1 || got=1
  [[ $got == "$want" ]] || fail "expected gate status $want for: $* ($(cat "$work/out"))"
}
on_app=""
gate 1 'LANTERN_ACCESS_TOKEN=cedar-ember-4821' "LANTERN_GATE_KEY=$(printf 'k%.0s' {1..31})"
gate 0 'LANTERN_ACCESS_TOKEN=cedar-ember-4821' "LANTERN_GATE_KEY=$(printf 'k%.0s' {1..32})"
unset LANTERN_ACCESS_TOKEN LANTERN_GATE_KEY
fqdn_stub() { local a; for a; do case $a in lantern-*) echo "${a#lantern-}.example.test" ;; esac; done; }
gate_env=$(azl() { fqdn_stub "$@"; }; lantern_gate_env group)
[[ "$gate_env" == $'LANTERN_ACCESS_TOKEN=secretref:lantern-access-token\nLANTERN_GATE_KEY=secretref:lantern-gate-key\nLANTERN_GATE_HUB=https://app.example.test\nLANTERN_GATE_ORIGINS=https://app.example.test,https://paths.example.test,https://pass.example.test,https://pay.example.test' ]] ||
  fail "unexpected gate environment: $gate_env"
gate_env=$(azl() { echo ""; }; lantern_gate_env group 2>/dev/null) && fail "missing ingress must fail"

# Database URLs: postgres:// with a host and database name; longer than a passcode, still no quotes or spaces.
db() {
  local want=$1 got=0; shift
  printf '%s\n' "$@" >"$work/file"
  rm -f "$work/applied"
  (LANTERN_SECRETS_FILE="$work/file"; lantern_ensure_database pay group app check) >"$work/out" 2>&1 || got=1
  [[ $got == "$want" ]] || fail "expected database status $want for: $* ($(cat "$work/out"))"
}
on_app=""
long_url="postgresql://lantern_pay:$(printf 'p%.0s' {1..140})@db.example.test:5432/lantern_pay?sslmode=require"
db 0 "PAY_DATABASE_URL=$long_url"
db 0 'PAY_DATABASE_URL=postgres://u:p@db.example.test/lantern_pay'
db 1 'PAY_DATABASE_URL=postgresql://u:p@db.example.test:5432/'
db 1 'PAY_DATABASE_URL=mysql://u:p@db.example.test/lantern_pay'
db 1 'PAY_DATABASE_URL="postgres://u:p@db.example.test/lantern_pay"'
db 1 'APP_DATABASE_URL=postgres://u:p@db.example.test/lantern_app'
on_app="pay-database-url"
db 0 '# stored already'
unset PAY_DATABASE_URL
[[ $(lantern_database_env pay) == "DATABASE_URL=secretref:pay-database-url" ]] || fail "unexpected database env: $(lantern_database_env pay)"

# release: only after promotion, and it deactivates every other revision.
mkdir "$work/bin" "$work/private"
cat >"$work/bin/az" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"ingress traffic show"*) printf '[{"revisionName":"%s","weight":100}]\n' "$(cat "$STUB/serving")" ;;
  *"revision list"*) cat "$STUB/active" ;;
  *"revision deactivate"*) while [[ $1 != --revision ]]; do shift; done; grep -vx "$2" "$STUB/active" >"$STUB/next"; mv "$STUB/next" "$STUB/active" ;;
  *) echo "unexpected az call: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$work/bin/az"
printf '%s\n' old-1 old-2 promoted >"$work/active"
echo promoted >"$work/private/candidate.txt"
release() { PATH="$work/bin:$PATH" STUB="$work" AZURE_SUBSCRIPTION_ID=stub LANTERN_PRIVATE_DIR="$work/private" bash "$root/infra/pass-lossless.sh" release; }
echo old-1 >"$work/serving"
release >"$work/out" 2>&1 && fail "release must refuse before promotion"
[[ $(wc -l <"$work/active") -eq 3 ]] || fail "a refused release changed revisions"
echo promoted >"$work/serving"
release >"$work/out" 2>&1 || fail "release failed: $(cat "$work/out")"
[[ $(cat "$work/active") == promoted ]] || fail "old revisions left active"

# A database-serving incumbent: stage needs a database record and disarmed restore secrets, and arm refuses.
cat >"$work/bin/az" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *activeRevisionsMode*) echo Multiple ;;
  *"ingress traffic show"*) echo '[{"revisionName":"inc","weight":100}]' ;;
  *"revision show"*DATABASE_URL*) echo 1 ;;
  *"secret list"*--show-values*) printf '[{"name":"pass-restore-state","value":"%s"},{"name":"pass-restore-wallet","value":"disarmed:"}]\n' "$(cat "$STUB/restore")" ;;
  *) echo "unexpected az call: $*" >&2; exit 1 ;;
esac
STUB
pass() { PATH="$work/bin:$PATH" STUB="$work" AZURE_SUBSCRIPTION_ID=stub LANTERN_PRIVATE_DIR="$work/private" bash "$root/infra/pass-lossless.sh" "$@"; }
echo 'abc:H4sI' >"$work/restore"
pass stage img >"$work/out" 2>&1 && fail "stage must refuse without a database record"
grep -q "run snapshot first" "$work/out" || fail "unexpected refusal: $(cat "$work/out")"
echo '{}' >"$work/private/db-state.json"
pass stage img >"$work/out" 2>&1 && fail "stage must refuse armed restore secrets on a database release"
grep -q "run disarm" "$work/out" || fail "unexpected refusal: $(cat "$work/out")"
LANTERN_NO_DATABASE=1 pass stage img >"$work/out" 2>&1 && fail "stage must refuse a file-based candidate for a database incumbent"
grep -q "file-based candidate" "$work/out" || fail "unexpected refusal: $(cat "$work/out")"
pass arm >"$work/out" 2>&1 && fail "arm must refuse a database incumbent"
grep -q "disarmed, not armed" "$work/out" || fail "unexpected refusal: $(cat "$work/out")"
echo "deployment script checks passed"
