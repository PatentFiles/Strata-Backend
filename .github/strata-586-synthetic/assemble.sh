#!/bin/bash
set -euo pipefail
node ./verify-pins.mjs parents
git -C source -c core.hooksPath=/dev/null checkout -q --detach refs/remotes/check/candidate
node ./verify-pins.mjs tree
