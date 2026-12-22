# Mapping Lab: interfaccia web + microservizio in un'unica immagine, sulla porta 8080.
#
#   docker build -t mapping-lab .
#   docker run --rm -p 8080:8080 mapping-lab        → http://localhost:8080
#
# Con Podman: podman build --format docker -t mapping-lab .   (il formato docker conserva l'HEALTHCHECK)
#
# Immagine già pronta, pubblicata da GitHub Actions (amd64 e arm64):
#   docker run --rm -p 8080:8080 ghcr.io/smarty1974/mapping-lab-app:latest
#
# Nomi delle immagini completi di registry: niente richieste di scelta con Podman.
# Dietro un registry o un proxy aziendale:
#   docker build \
#     --build-arg BUILD_IMAGE=nexus.example.it/library/node:22-bookworm-slim \
#     --build-arg RUNTIME_IMAGE=nexus.example.it/library/node:22-alpine \
#     --build-arg NPM_REGISTRY=https://nexus.example.it/repository/npm-group/ \
#     --build-arg HTTPS_PROXY=http://proxy:3128 \
#     -t mapping-lab .

# La build usa Debian (glibc): i binari nativi di Vite/esbuild si installano senza sorprese.
ARG BUILD_IMAGE=docker.io/library/node:22-bookworm-slim
# L'esecuzione usa Alpine: serve solo Node, l'API è un unico file senza node_modules.
ARG RUNTIME_IMAGE=docker.io/library/node:22-alpine

# ── 1. dipendenze: si ricostruisce solo se cambia un package.json o il lockfile ──────────
# Build sulla piattaforma della macchina che costruisce (il risultato è JavaScript, uguale per tutte):
# le immagini arm64 per i Mac non passano dall'emulazione per npm install e Vite.
FROM --platform=$BUILDPLATFORM ${BUILD_IMAGE} AS deps
WORKDIR /repo
ARG NPM_REGISTRY=
# package*.json prende anche package-lock.json, se c'è (e non fallisce se manca, anche con Podman).
COPY package*.json .npmrc ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/cobol/package.json packages/cobol/
COPY packages/spec-model/package.json packages/spec-model/
COPY packages/rule-engine/package.json packages/rule-engine/
COPY packages/codegen/package.json packages/codegen/
RUN --mount=type=cache,target=/root/.npm \
    if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
 && if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts --no-audit; fi

# ── 2. build e test ──────────────────────────────────────────────────────────────────
FROM deps AS build
ARG RUN_TESTS=true
COPY . .
ARG APP_VERSION=
ARG APP_COMMIT=
RUN npm run build \
 && if [ "$RUN_TESTS" = "true" ]; then npm test; fi \
 && node -e "const v=process.env.APP_VERSION||require('./package.json').version;require('fs').writeFileSync('apps/api/dist/release.json',JSON.stringify({version:v,commit:process.env.APP_COMMIT||undefined}))"

# ── 3. immagine finale ───────────────────────────────────────────────────────────────
FROM ${RUNTIME_IMAGE} AS runtime
ARG APP_VERSION=
ARG SOURCE_URL=https://github.com/Smarty1974/mapping-lab-app
LABEL org.opencontainers.image.title="Mapping Lab" \
      org.opencontainers.image.description="Regole di mapping YAML: laboratorio web, API ed esportazione Quarkus/Spark" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.source="${SOURCE_URL}"
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data
WORKDIR /app
# Proprietario 1000, gruppo 0: i file restano leggibili anche con l'UID casuale di OpenShift.
COPY --from=build --chown=1000:0 /repo/apps/api/dist/server.cjs ./server.cjs
COPY --from=build --chown=1000:0 /repo/apps/web/dist ./public
COPY --from=build --chown=1000:0 /repo/apps/api/openapi.yaml ./openapi.yaml
# Versione e commit della build (letti da /api/v1/info e /health).
COPY --from=build --chown=1000:0 /repo/apps/api/dist/release.json ./release.json
# Regole salvate dal laboratorio: montare un volume su /data per conservarle.
RUN mkdir -p /data && chown 1000:0 /data && chmod 770 /data
VOLUME /data
USER 1000
EXPOSE 8080
# Controllo con Node stesso: nessuna dipendenza da wget o curl nell'immagine.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.cjs"]
