# syntax=docker/dockerfile:1
#
# Production image. Built by CI and pushed to ECR; see scripts/deploy.sh.
#
#   docker build -t lwc-data-server .
#   docker run --rm --env-file .env -p 127.0.0.1:3001:3001 lwc-data-server
#   docker run --rm --env-file .env lwc-data-server node dist/scripts/migrate.js
#   docker run --rm --env-file .env lwc-data-server node dist/scripts/seed.js

# ---------- build ----------
FROM node:22-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---------- runtime ----------
FROM node:22-slim AS runtime
WORKDIR /app

# DATABASE_SSL_CA: the database client verifies the server certificate against it
# (src/db/index.ts sslConfig). .env can override it, or set DATABASE_SSL=false for
# a database without TLS.
ENV NODE_ENV=production \
    PORT=3001 \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    DATABASE_SSL_CA=/app/certs/rds-global-bundle.pem

# The AWS RDS CA bundle (all regions), fetched at build time. The directory is made
# first: ADD --chmod would apply 644 to a directory it creates, and `node` couldn't enter it.
RUN mkdir -p /app/certs
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# dist/ holds dist/src (the app), dist/scripts (migrate, baseline, seeds) and
# dist/package.json (read by the front page for the version).
COPY --from=build /app/dist ./dist
# The PMN seed CSV is deliberately not shipped: production data comes from the
# v2 database, so seed.js here only seeds the admin user.
# Migrations for dist/scripts/migrate.js, resolved from the working directory.
COPY drizzle ./drizzle
# Served by GET /openapi.yaml, read from the working directory; boot fails if missing.
COPY openapi.yaml ./

ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/terrisbecker/lwc-data-server" \
      org.opencontainers.image.revision="${GIT_SHA}"

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/src/index.js"]
