# Node 24 LTS on Debian. Override only to use a registry mirror.
ARG NODE_IMAGE=node:24-bookworm-slim

# ---- dependencies ----
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /app
# better-sqlite3 normally downloads a prebuilt binary. These let it compile if it can't.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && node -e "new (require('better-sqlite3'))(':memory:').close()" \
 && npm cache clean --force

# ---- runtime ----
FROM ${NODE_IMAGE}
# The default `sh` can stay between npm and Node and swallow SIGTERM. Bash replaces
# itself with Node, so stop signals arrive and the bot shuts down cleanly.
# npm must also not try to write to the read-only filesystem.
ENV NODE_ENV=production \
    npm_config_script_shell=/bin/bash \
    npm_config_update_notifier=false \
    npm_config_cache=/tmp/.npm \
    npm_config_logs_max=0
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY assets ./assets
# A new named volume copies this ownership, so the bot can write to it.
RUN mkdir data && chown node:node data
USER node
VOLUME ["/app/data"]
CMD ["npm", "start"]
