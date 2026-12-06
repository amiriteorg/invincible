#!/usr/bin/env bash
# sudoers.sh <user> <zones>: the CI runner's sudo rule (fork/ultra/runner/setup.sh writes it to /etc/sudoers.d/invci). For
# each zone this machine deploys to (<zones>: "<zone> <port>" lines, /etc/invz-deploy.zones), its deploy of a commit and its
# rollback, plain or --now; no other command, and no other arguments: none can roll back a zone the runner doesn't deploy.
set -euo pipefail
user=${1:?user} zones=${2:?zones file}
commands=()
# A last line with no newline after it is a zone too.
while read -r zone port _ || [ -n "${zone:-}" ]; do
  [[ ${zone:-} =~ ^[a-z0-9]{2,12}$ && ${port:-} =~ ^[0-9]+$ ]] || continue
  commands+=("/usr/local/sbin/invz-deploy $zone *" "/usr/local/sbin/invz-rollback $zone" "/usr/local/sbin/invz-rollback $zone --now")
done < "$zones"
[ ${#commands[@]} -gt 0 ] || { echo "no zone in $zones" >&2; exit 1; }
joined=$(printf ', %s' "${commands[@]}")
printf '%s ALL=(root) NOPASSWD: %s\n' "$user" "${joined:2}"
