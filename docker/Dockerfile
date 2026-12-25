# bench runner: everything the harness needs to materialize and grade scenarios.
# - php 8.3 CLI (pdo_sqlite, sqlite3, mbstring bundled; zip installed for composer)
# - composer 2 (framework deps of scenario workspaces are installed per matrix cell)
# - node 24 LTS (the zero-dependency harness itself) + git (workspaces are git repos)
#
# The images this builds on are pinned by digest. The tag beside each digest is what it
# was on the day it was pinned. To move to a newer image, look the digest up, replace it
# here together with its tag (and in .nvmrc or CI where they name the same line), then
# rebuild and run the gate:
#   docker buildx imagetools inspect php:8.3-cli-bookworm --format '{{.Manifest.Digest}}'
FROM php:8.3-cli-bookworm@sha256:ab657f49471efd8ec265ce14ee20a855e19aee3f3ed3c55910528dab9fa3ffd8

# Exact versions of what is installed on top of the base images. The digests above do not
# cover these; bump them here.
ARG PECL_REDIS_VERSION=6.3.0
ARG CODEX_VERSION=0.177.1
# The harness runs unprivileged. Match these to the host user when the checkout has to
# stay writable from inside the container; compose starts the service as the same ids,
# and reads them again on every `docker compose run` (see README, "The runner image").
ARG BENCH_UID=1000
ARG BENCH_GID=1000

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        git \
        unzip \
        libzip-dev \
    && docker-php-ext-install zip \
    && pecl install redis-${PECL_REDIS_VERSION} \
    && docker-php-ext-enable redis \
    && rm -rf /var/lib/apt/lists/*

# Composer binary from the official image.
COPY --from=composer:2@sha256:7300b1d7254fa3d1db0d6b30f006f7898fc768f28db6720607cb66e59566032f /usr/bin/composer /usr/bin/composer

# Node from the official image: no `curl | bash` installer to trust, and the binaries are
# built for the same Debian release as the base image. .nvmrc and CI track this line.
COPY --from=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

# OpenAI Codex CLI, pinned: lets the runner grade real agents in-container via
#   bench run --agent "codex exec -C {{workspace}} --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check ..."
# with the host's Codex credential mounted (docker compose run -v ~/.codex/auth.json:/home/bench/.codex/auth.json).
RUN npm install -g @openai/codex@${CODEX_VERSION}

# Workspaces are bind-mounted from (possibly Windows-owned) paths: trust them all.
RUN git config --system --add safe.directory '*'

# Persist composer's package cache across runs (named volume in compose)
ENV COMPOSER_CACHE_DIR=/tmp/composer-cache

RUN groupadd --gid "${BENCH_GID}" bench \
    && useradd --uid "${BENCH_UID}" --gid "${BENCH_GID}" --create-home --shell /bin/sh bench
WORKDIR /app

# A named volume mounted on a directory the image owns starts out with that directory's
# owner, so fresh volumes are writable by bench. A volume that predates this user needs,
# once:  docker compose run --rm --user root bench chown -R bench:bench /app/var /tmp/composer-cache
# The Codex CLI keeps its state in /home/bench/.codex. The directory is bench's own, so
# that mounting just the credential file leaves it writable:
#   docker compose run --rm -v ~/.codex/auth.json:/home/bench/.codex/auth.json bench ...
RUN mkdir -p /app/var /tmp/composer-cache /home/bench/.codex \
    && chown bench:bench /app/var /tmp/composer-cache /home/bench/.codex

USER bench

CMD ["node", "bin/bench.mjs"]
