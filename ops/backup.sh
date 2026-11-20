#!/bin/bash
# Root-only systemd entry point. Both this job and deployment take this lock.
set -euo pipefail
export PATH=/opt/pm-node/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec 9>/run/lock/pm-web-maintenance.lock
flock -n 9 || { echo 'Another maintenance operation holds the lock'; exit 1; }
app=/WWW/pm-web-current
data='/WWW/PM WEB SITE/data'
root=/WWW/pm-web-backups/managed
marker=/WWW/pm-web-maintenance
cd "$app"
systemctl is-active --quiet pm-web
started=$(date +%s)
stopped=0
marked=0
phase=${1:-backup}
[[ "$phase" == backup || "$phase" == retention ]] || exit 2
pidfile=$(mktemp /run/pm-web-backup-pid.XXXXXX)
unlock_worker() {
  node --experimental-strip-types scripts/data-maintenance.ts unlock \
    --data "$1" --expected-pid "$backup_pid" --expected-purpose "$2" || result=1
}
restart() {
  result=$?
  trap - EXIT HUP INT TERM
  if [ "$result" != 0 ] && read -r backup_pid < "$pidfile"; then
    # A killed worker can leave its own lock behind.
    if [ "$phase" = retention ]; then
      unlock_worker "$root" backup-retention
    else
      unlock_worker "$data" backup
      unlock_worker "$root" backup-policy
    fi
  fi
  if [ "$stopped" = 1 ]; then
    systemctl start pm-web || result=1
    ready=0
    for attempt in $(seq 1 40); do
      if curl -fsS --max-time 2 http://127.0.0.1:3000/ -o /dev/null; then ready=1; break; fi
      sleep 0.5
    done
    [ "$ready" = 1 ] || result=1
  fi
  if [ "$marked" = 1 ]; then rm -f -- "$marker" || result=1; fi
  rm -f -- "$pidfile" || result=1
  if [ "$phase" = backup ]; then
    elapsed=$(( $(date +%s) - started ))
    [ "$elapsed" -le 300 ] || result=1
    echo "backup_exit=$result total_maintenance_seconds=$elapsed"
  fi
  exit "$result"
}
run_policy() {
  local limit=$1; shift
  timeout --signal=TERM --kill-after=5s "$limit" bash -c 'printf "%s\n" "$$" > "$1"; shift; exec node "$@"' \
    bash "$pidfile" --experimental-strip-types scripts/backup-policy.ts "$@" --data "$data" --root "$root"
}
trap restart EXIT
trap 'exit 130' HUP INT TERM
if [ "$phase" = retention ]; then
  run_policy 660s retention --apply yes --delete-expired-confirmed yes
  exit
fi
(set -o noclobber; : > "$marker")
marked=1
stopped=1
systemctl stop pm-web
run_policy 235s run --offline-confirmed yes --manual yes
