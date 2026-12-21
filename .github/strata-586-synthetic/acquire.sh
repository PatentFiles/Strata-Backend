#!/bin/bash
set -euo pipefail
# WORKDIR is already /q. A redundant cd exports OLDPWD before the guard.
test "$(pwd -P)" = /q
node guard.mjs inputs
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
test "$(pnpm --version)" = 9.15.9
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
git init -q source
git -C source -c credential.helper= -c core.hooksPath=/dev/null -c http.followRedirects=false fetch --no-tags --depth=64 https://github.com/PatentFiles/Strata-Backend.git d19655a467b23713392d30fef3670eaa1cc70a8f:refs/remotes/check/tested-main refs/pull/585/head:refs/remotes/check/585 refs/pull/586/head:refs/remotes/check/candidate
bash assemble.sh
# Only the lockfile is needed for network acquisition. No repository code,
# lifecycle scripts or fixture setup is executed with external network.
mkdir /q/packages
cp source/pnpm-lock.yaml source/pnpm-workspace.yaml /q/packages/
printf '%s\n' 'auto-install-peers=false' 'strict-peer-dependencies=false' > /q/packages/.npmrc
cd /q/packages
pnpm fetch --ignore-scripts --store-dir=/q/store
