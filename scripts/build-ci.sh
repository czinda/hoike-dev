#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
mkdir -p .build
export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v rustup >/dev/null; then
  curl --fail --location --retry 3 --proto '=https' --tlsv1.2 https://sh.rustup.rs -o .build/rustup-init.sh
  sh .build/rustup-init.sh -y --profile minimal --default-toolchain none --no-modify-path
fi
rustup toolchain install 1.97 --profile minimal
export RUSTUP_TOOLCHAIN=1.97

# AWS-LC needs CMake, which the build image does not guarantee. No root required.
if ! command -v cmake >/dev/null; then
  python3 -m venv .build/cmake-env
  .build/cmake-env/bin/pip install --disable-pip-version-check cmake==4.1.2
  export PATH="$ROOT/.build/cmake-env/bin:$PATH"
fi

REF="$(tr -d '\n\r' < HOIKE_REF)"
[[ "$REF" =~ ^[0-9a-f]{40}$ ]] || { echo 'HOIKE_REF must contain a full Git commit SHA.' >&2; exit 1; }
SOURCE="$ROOT/.build/hoike-source"
if [[ ! -d "$SOURCE/.git" ]]; then
  git init "$SOURCE"
  git -C "$SOURCE" remote add origin https://github.com/czinda/hoike.git
fi
git -C "$SOURCE" fetch --depth 1 origin "$REF"
git -C "$SOURCE" checkout --detach "$REF"
make build HOIKE_REPO="$SOURCE"
