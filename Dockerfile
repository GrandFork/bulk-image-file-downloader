FROM apify/actor-node:24-slim@sha256:24758ecee9767d536da60c5b0364b68714055f8cd4a945ceba1da326610f1b02 AS base
USER root
WORKDIR /opt/actor

FROM base AS dependencies
COPY package.json package-lock.json ./
# A local verification build can seed npm with the content-addressed lockfile blobs.
# The normal build copies just the lockfile and retrieves the locked dependencies.
ARG NPM_SEED=package-lock.json
ARG NPM_OFFLINE=false
COPY ${NPM_SEED} /opt/npm-cache/
ENV npm_config_cache=/opt/npm-cache npm_config_update_notifier=false

FROM dependencies AS build
RUN npm ci --offline=${NPM_OFFLINE} --include=optional --include=dev --ignore-scripts --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npm run build

FROM dependencies AS production
RUN npm ci --offline=${NPM_OFFLINE} --include=optional --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production HOME=/tmp
COPY --from=production /opt/actor/node_modules ./node_modules
COPY --from=build /opt/actor/dist ./dist
COPY package.json ./
COPY examples/demo.json examples/master.csv examples/feed.csv ./examples/
COPY examples/files/ ./examples/files/
RUN mkdir -p storage && chown 1000:1000 storage
USER 1000:1000
CMD ["node", "dist/main.js"]
