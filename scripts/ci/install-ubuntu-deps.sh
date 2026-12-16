#!/usr/bin/env bash
set -euo pipefail

read -r -a packages <<< "${1:-}"
browser="${2:-}"
missing=()

for package in "${packages[@]}"; do
    if [ "$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || true)" != installed ]; then
        missing+=("$package")
    fi
done

browser_deps=false
if [ -n "$browser" ] && ! pnpm exec playwright install-deps --dry-run "$browser"; then
    browser_deps=true
fi

if [ "${#missing[@]}" -eq 0 ] && [ "$browser_deps" = false ]; then
    exit 0
fi

# These dependencies are from Ubuntu. A preloaded vendor repository must not
# block installation from the signed Ubuntu archive.
if [ "${EXOJS_RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then
    config=/etc/apt/apt.conf.d/99-exojs-ubuntu-sources
    sudo test ! -e "$config"
    trap 'sudo rm -f -- "$config"' EXIT
    sudo tee "$config" >/dev/null <<'APT'
Dir::Etc::sourcelist "/etc/apt/sources.list.d/ubuntu.sources";
Dir::Etc::sourceparts "-";
APT
fi

retry="$(dirname "$0")/retry-setup.sh"
if [ "${#missing[@]}" -gt 0 ]; then
    bash "$retry" sudo apt-get -o Acquire::Retries=2 update
    bash "$retry" sudo apt-get -o Acquire::Retries=2 install -y --no-install-recommends "${missing[@]}"
fi

if [ "$browser_deps" = true ]; then
    bash "$retry" pnpm exec playwright install-deps "$browser"
fi
