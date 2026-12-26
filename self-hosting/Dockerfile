# foldrun on one machine: the dashboard, the API and the engine in one
# container, every agent step in a throwaway container beside it (through
# the host's Docker socket). Built from the public repositories, side by side:
#
#   foldrun/
#     foldrun-core/  foldrun-platform/  foldrun-web/  foldrun-docs/
#
#   cd foldrun/foldrun-web/self-hosting && docker compose up -d --build
#
# The context is that parent folder (docker-compose.yml says so); the ignore
# file is Dockerfile.dockerignore beside this file.

ARG NODE_IMAGE=node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY foldrun-core/package.json foldrun-core/package-lock.json ./foldrun-core/
RUN cd foldrun-core && npm ci --ignore-scripts
COPY foldrun-platform/package.json foldrun-platform/package-lock.json ./foldrun-platform/
RUN cd foldrun-platform && npm ci --ignore-scripts
COPY foldrun-web/package.json foldrun-web/package-lock.json ./foldrun-web/
RUN cd foldrun-web && npm ci
COPY foldrun-core ./foldrun-core
COPY foldrun-platform ./foldrun-platform
COPY foldrun-web ./foldrun-web
COPY foldrun-docs ./foldrun-docs
# core's compiled dist: the step runner image is built from it (npm pack) and
# its tag is a fingerprint of it, so it must be this core's — or an upgrade
# would keep running the previous runner.
RUN cd foldrun-core && npx tsc -p tsconfig.json
# The assistant's docs index, then the dashboard. The docs and help pages
# read the markdown per request (28 Oct 2026: the enforced CSP's nonce needs
# a per-request render), so the top-level *.md stay; the rest goes.
RUN cd foldrun-web && node scripts/assistant-docs.mjs && cp assistant-docs.json ../foldrun-platform/assistant-docs.json \
 && npx next build && find /app/foldrun-docs -mindepth 1 -maxdepth 1 ! -name '*.md' -exec rm -rf {} +

FROM ${NODE_IMAGE}
# No npm, npx or corepack in the image that ships (FOL-762, 9 Dec 2026): npm's
# bundled tar carries HIGH CVEs; the platform runs node directly and packs core
# for the runner image with the OS tar (core packInstalledCore).
# python3 for agents' scripts the platform runs itself; the Docker CLI (from
# Docker's signed apt repository, its key checked by fingerprint) to start
# each step's container through the mounted socket.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates curl git gnupg python3 python3-venv \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg \
 && gpg --show-keys --with-colons /etc/apt/keyrings/docker.gpg | grep -q '^fpr:::::::::9DC858229FC7DD38854AE2D88D81803C0EBFCD88:$' \
 && echo "deb [signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends docker-ce-cli \
 && apt-get purge -y gnupg && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* \
    /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
WORKDIR /app
COPY --from=build /app /app
ENV NODE_ENV=production
ENV FOLDRUN_DATA=/data
# One process: the dashboard and API, and beside them the queue, the
# scheduler and the egress proxy (instrumentation.ts starts them).
ENV FOLDRUN_ROLE=all
ENV FOLDRUN_RUN_ISOLATION=container
EXPOSE 3900 8090
WORKDIR /app/foldrun-web
# Root, deliberately: it drives steps through the mounted Docker socket
# (root:docker on the host), and the /data volume is root-owned. The socket
# makes it root-equivalent anyway; the step containers are the sandbox.
USER root
# serve.mts: Next plus the run socket (FOL-687); `next start` cannot take a WebSocket upgrade.
CMD ["node", "--experimental-strip-types", "--no-warnings", "serve.mts"]
