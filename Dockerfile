# syntax=docker/dockerfile:1
#
# Production image. Built by CI and pushed to ECR; see scripts/deploy.sh.
#
#   docker build -t lwc-data-server .
#   docker run --rm --env-file .env -p 127.0.0.1:3001:3001 lwc-data-server
#   docker run --rm --env-file .env lwc-data-server npx prisma migrate deploy
#   docker run --rm --env-file .env lwc-data-server node dist/prisma/seed.js

# ---------- build ----------
FROM node:22-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# The generated client is gitignored and tsc imports it, so generate first.
RUN npx prisma generate && npm run build

# ---------- runtime ----------
FROM node:22-slim AS runtime
WORKDIR /app

# Prisma's schema engine (used by `migrate deploy`) needs libssl, which slim lacks.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=3001 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# dist/ is self-contained: dist/src (app), dist/generated (compiled Prisma client),
# dist/prisma (compiled seeds) and dist/package.json (read by src/home/home.ts).
COPY --from=build /app/dist ./dist
# seed.ts reads the CSV relative to its own __dirname.
COPY prisma/seed_data/seed-data.csv ./dist/prisma/seed_data/seed-data.csv
# What `prisma migrate deploy` needs.
COPY prisma.config.ts ./
COPY prisma/schema.prisma ./prisma/schema.prisma
COPY prisma/migrations ./prisma/migrations
# Read from process.cwd() at boot; boot fails if it's missing.
COPY openapi.yaml ./

ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/terrisbecker/lwc-data-server" \
      org.opencontainers.image.revision="${GIT_SHA}"

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/src/index.js"]
