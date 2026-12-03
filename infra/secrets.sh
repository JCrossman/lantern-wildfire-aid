# Sign-in passcodes, the shared access gate and each service's database for deployment. Sourced by deploy.sh and
# pass-lossless.sh, which define azl().
# Values come from the environment, else from LANTERN_SECRETS_FILE (NAME=value lines, kept outside the
# repository). They are never printed and never placed on a process command line.

lantern_passcode_names() {
  case "$1" in
    app) echo COORDINATOR_PASSCODE ;;
    pass) echo DESK_PASSCODE ;;
    pay) echo MERCHANT_PASSCODE GOV_PASSCODE ;;
  esac
}
# The same access token and signing key go on all four apps (app, paths, pass, pay).
lantern_gate_secret_names() { echo LANTERN_ACCESS_TOKEN LANTERN_GATE_KEY; }
lantern_secret_name() { tr 'A-Z_' 'a-z-' <<<"$1"; } # DESK_PASSCODE -> desk-passcode
# Each service keeps its durable state in its own PostgreSQL database: PAY_DATABASE_URL -> secret pay-database-url.
lantern_database_name() { echo "$(tr 'a-z' 'A-Z' <<<"$1")_DATABASE_URL"; }

# lantern_ensure_passcodes SERVICE GROUP APP check|apply
lantern_ensure_passcodes() { lantern_ensure_secrets "$2" "$3" "$4" $(lantern_passcode_names "$1"); }
# lantern_ensure_gate GROUP APP check|apply
lantern_ensure_gate() { lantern_ensure_secrets "$1" "$2" "$3" $(lantern_gate_secret_names); }
# lantern_ensure_database SERVICE GROUP APP check|apply
lantern_ensure_database() { lantern_ensure_secrets "$2" "$3" "$4" "$(lantern_database_name "$1")"; }
# The service reads its database from DATABASE_URL: lantern_database_env SERVICE
lantern_database_env() { echo "DATABASE_URL=secretref:$(lantern_secret_name "$(lantern_database_name "$1")")"; }

# lantern_secret_value NAME: the trimmed value from the environment, else from LANTERN_SECRETS_FILE (may be empty).
lantern_secret_value() {
  local name=$1 value
  value=${!name:-}
  if [[ -z "$value" && -n "${LANTERN_SECRETS_FILE:-}" ]]; then
    [[ -r "$LANTERN_SECRETS_FILE" ]] || { echo "Cannot read LANTERN_SECRETS_FILE." >&2; return 1; }
    value=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$name=//p" "$LANTERN_SECRETS_FILE" | head -1)
  fi
  # Trim as the services do, so the length checked is the length they see.
  value=${value#"${value%%[![:space:]]*}"}
  printf '%s' "${value%"${value##*[![:space:]]}"}"
}

# lantern_ensure_secrets GROUP APP check|apply NAME...
# check: fail unless every secret has a usable value or is already stored on the app.
# apply: the same, then store the supplied values as Container Apps secrets.
lantern_ensure_secrets() {
  local group=$1 app=$2 action=$3 name value stored min max supplied=()
  local database_url='^postgres(ql)?://[^/?#[:space:]]+/[A-Za-z0-9_]+([?][^#]*)?$'
  shift 3
  stored=$(azl containerapp secret list -g "$group" -n "$app" --query '[].name' -o tsv) || return 1
  for name in "$@"; do
    value=$(lantern_secret_value "$name") || return 1
    case "$value" in *[\"\'[:space:]]*) echo "$name must not contain quotes or spaces." >&2; return 1 ;; esac
    min=12 max=128
    case "$name" in
      LANTERN_GATE_KEY) min=32 ;;
      *_DATABASE_URL)
        max=2048
        [[ -z "$value" || "$value" =~ $database_url ]] || { echo "$name must be a postgres:// URL that names its database." >&2; return 1; } ;;
    esac
    if [[ -n "$value" ]]; then
      [[ ${#value} -ge $min && ${#value} -le $max ]] || { echo "$name must be $min to $max characters." >&2; return 1; }
      export "$name=$value"
      supplied+=("$name")
    elif ! grep -qx "$(lantern_secret_name "$name")" <<<"$stored"; then
      echo "$app has no $name yet. Set it in the environment or point LANTERN_SECRETS_FILE at your private file." >&2
      return 1
    elif [[ "$action" == apply ]]; then
      echo "No new $name supplied; keeping the one stored on $app."
    fi
  done
  [[ "$action" == apply && ${#supplied[@]} -gt 0 ]] || return 0
  # Set the values in-process so they never appear in a local process list.
  lantern_az_run "$subscription" "$group" "$app" "${supplied[@]}" <<'PY' || { echo "Could not store the secrets on $app." >&2; return 1; }
import os, sys
from azure.cli.core import get_default_cli
sub, group, app, *names = sys.argv[1:]
secrets = [n.lower().replace("_", "-") + "=" + os.environ[n] for n in names]
sys.exit(get_default_cli().invoke(["containerapp", "secret", "set", "-g", group, "-n", app, "--subscription", sub, "--only-show-errors", "-o", "none", "--secrets", *secrets]))
PY
  echo "Stored ${supplied[*]} on $app (values not shown)."
}

# Prints the gate's environment, one NAME=value per line for --set-env-vars: secret references,
# the app as the hub where the token is entered, and the four public origins it may hand off to.
lantern_gate_env() {
  local group=$1 name fqdn origins=()
  for name in lantern-app lantern-paths lantern-pass lantern-pay; do
    fqdn=$(azl containerapp show -g "$group" -n "$name" --query properties.configuration.ingress.fqdn -o tsv) || return 1
    [[ "$fqdn" =~ ^[a-z0-9.-]+$ ]] || { echo "No ingress for $name." >&2; return 1; }
    origins+=("https://$fqdn")
  done
  for name in $(lantern_gate_secret_names); do echo "$name=secretref:$(lantern_secret_name "$name")"; done
  echo "LANTERN_GATE_HUB=${origins[0]}"
  echo "LANTERN_GATE_ORIGINS=$(IFS=,; echo "${origins[*]}")"
}

# Runs a Python script from stdin inside the Azure CLI's own interpreter: lantern_az_run [args...] <<script
lantern_az_run() {
  if [[ -n "${LANTERN_AZ_PYTHON:-}" ]]; then "$LANTERN_AZ_PYTHON" -I - "$@"; return; fi
  local az_bin python site
  az_bin=$(command -v az) || { echo "Azure CLI not found." >&2; return 1; }
  # Linux packages and the Homebrew formula name their interpreter in the launcher.
  python=$(sed -nE 's#.* (/[^ ]*/bin/python[0-9.]*) -Im azure\.cli.*#\1#p' "$az_bin" | head -1)
  if [[ -x "$python" ]]; then "$python" -I - "$@"; return; fi
  # The Homebrew cask launcher puts the CLI on PYTHONPATH instead.
  python=$("$az_bin" --version 2>/dev/null | sed -nE "s/^Python location '(.+)'.*/\1/p")
  site=$(compgen -G "$(dirname "$(realpath "$az_bin")")/../lib/python*/site-packages" | head -1)
  [[ -x "$python" && -d "$site" ]] || { echo "Could not locate the Azure CLI's Python; set LANTERN_AZ_PYTHON." >&2; return 1; }
  PYTHONPATH="$site" "$python" -s -P - "$@"
}
