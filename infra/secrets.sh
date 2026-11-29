# Sign-in passcodes for deployment. Sourced by deploy.sh and pass-lossless.sh, which define azl().
# Values come from the environment, else from LANTERN_SECRETS_FILE (NAME=value lines, kept outside the
# repository). They are never printed and never placed on a process command line.

lantern_passcode_names() {
  case "$1" in
    app) echo COORDINATOR_PASSCODE ;;
    pass) echo DESK_PASSCODE ;;
    pay) echo MERCHANT_PASSCODE GOV_PASSCODE ;;
  esac
}
lantern_secret_name() { tr 'A-Z_' 'a-z-' <<<"$1"; } # DESK_PASSCODE -> desk-passcode

# lantern_ensure_passcodes SERVICE GROUP APP check|apply
# check: fail unless every passcode has a usable value or is already stored on the app.
# apply: the same, then store the supplied values as Container Apps secrets.
lantern_ensure_passcodes() {
  local service=$1 group=$2 app=$3 action=$4 name value stored supplied=()
  stored=$(azl containerapp secret list -g "$group" -n "$app" --query '[].name' -o tsv) || return 1
  for name in $(lantern_passcode_names "$service"); do
    value=${!name:-}
    if [[ -z "$value" && -n "${LANTERN_SECRETS_FILE:-}" ]]; then
      [[ -r "$LANTERN_SECRETS_FILE" ]] || { echo "Cannot read LANTERN_SECRETS_FILE." >&2; return 1; }
      value=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$name=//p" "$LANTERN_SECRETS_FILE" | head -1)
    fi
    # Trim as the services do, so the length checked here is the length they see.
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    case "$value" in *[\"\'[:space:]]*) echo "$name must not contain quotes or spaces." >&2; return 1 ;; esac
    if [[ -n "$value" ]]; then
      [[ ${#value} -ge 12 && ${#value} -le 128 ]] || { echo "$name must be 12 to 128 characters." >&2; return 1; }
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
  lantern_az_run "$subscription" "$group" "$app" "${supplied[@]}" <<'PY' || { echo "Could not store the passcodes on $app." >&2; return 1; }
import os, sys
from azure.cli.core import get_default_cli
sub, group, app, *names = sys.argv[1:]
secrets = [n.lower().replace("_", "-") + "=" + os.environ[n] for n in names]
sys.exit(get_default_cli().invoke(["containerapp", "secret", "set", "-g", group, "-n", app, "--subscription", sub, "--only-show-errors", "-o", "none", "--secrets", *secrets]))
PY
  echo "Stored ${supplied[*]} on $app (values not shown)."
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
