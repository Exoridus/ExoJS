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
    sources=$(sudo mktemp /etc/apt/exojs-XXXXXXXX.sources)
    trap 'sudo rm -f -- "$config" "$sources"' EXIT

    # Slow Azure mirror transfers can consume the whole graphics job. Keep
    # the image's suites, components and signing keys, including security.
    original=/etc/apt/sources.list.d/ubuntu.sources
    if [ "$(dpkg --print-architecture)" = amd64 ] &&
        grep -qs '://azure\.archive\.ubuntu\.com/' "$original" /etc/apt/apt-mirrors.txt; then
        sed -E 's#^(URIs:[[:space:]]+)(mirror\+file:/+etc/apt/apt-mirrors\.txt|https?://azure\.archive\.ubuntu\.com/ubuntu)/?[[:space:]]*$#\1https://archive.ubuntu.com/ubuntu/#' "$original" | sudo tee "$sources" >/dev/null
    else
        sudo cp "$original" "$sources"
    fi
    sudo chmod 644 "$sources"
    sudo tee "$config" >/dev/null <<APT
Dir::Etc::sourcelist "$sources";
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
