#!/bin/sh
set -eu
umask 077

report=$(mktemp /run/nodexora-ufw/status.XXXXXXXX)
trap 'rm -f -- "$report"' EXIT

# UFW's read-only command still needs root. Never pass caller-supplied arguments.
(
    ulimit -f 128
    LC_ALL=C /usr/sbin/ufw status verbose >"$report"
)
[ "$(wc -c <"$report")" -le 131072 ]
chgrp dvor "$report"
chmod 0640 "$report"
mv -fT -- "$report" /run/nodexora-ufw/status
