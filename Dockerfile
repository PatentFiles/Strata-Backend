# Used only by Strata-Crypto when Railway cannot clear a leftover Dockerfile builder path.
# Kalshi services stay on Railpack with the repository railway-build / railway-launch entry points.
FROM node:24.22.3-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@9.15.9 --activate

WORKDIR /app
COPY . .

ARG RAILWAY_GIT_COMMIT_SHA
ARG RAILWAY_GIT_BRANCH=main
ENV RAILWAY_GIT_COMMIT_SHA=${RAILWAY_GIT_COMMIT_SHA}
ENV RAILWAY_GIT_BRANCH=${RAILWAY_GIT_BRANCH}

RUN pnpm install --frozen-lockfile \
  && node scripts/railway-build.mjs api

ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "scripts/railway-launch.mjs", "crypto"]
