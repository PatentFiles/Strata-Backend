# syntax=docker/dockerfile:1
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS inputs
COPY guard.mjs /q/guard.mjs
RUN chown -R node:node /q
WORKDIR /q
USER node
RUN node guard.mjs inputs
USER root
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates postgresql-17 postgresql-client-17 gcc libc6-dev && npm install --ignore-scripts -g pnpm@9.15.9
USER node
COPY --chown=node:node . /q/
RUN sha256sum --check SHA256SUMS && bash acquire.sh
FROM inputs AS fixture
RUN --network=none node guard.mjs fixture && gcc -std=c11 -O2 -Wall -Wextra -Werror -static -o native-denial native-denial.c && gcc -std=c11 -O2 -Wall -Wextra -Werror -static -o unix-preflight unix-preflight.c
RUN --network=none node guard.mjs fixture && cd /q/source && pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir=/q/store
ENTRYPOINT ["/bin/bash","/q/host-only.sh"]
FROM fixture AS unsupported_default
RUN --network=none exit 78
