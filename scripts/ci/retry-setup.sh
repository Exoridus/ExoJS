#!/usr/bin/env bash
# Use only for setup commands that can be repeated after a transport failure.
set -u
for attempt in 1 2 3; do
    if "$@"; then
        exit 0
    else
        status=$?
    fi
    if [ "$attempt" -lt 3 ]; then
        printf '::warning::Infrastructure setup attempt %s failed (exit %s); retrying %s\n' "$attempt" "$status" "$1"
        sleep "$((attempt * 3))"
    fi
done
exit "$status"
