#!/usr/bin/env bash
# Deploy a CI-built image from ECR: pull → migrate → [seed] → swap container →
# /health probe → on failure, restart the previous container.
#
# Run on the prod server:
#   ./scripts/deploy.sh [--seed] [--no-pull] [--baseline] [TAG]
#
#   TAG         image tag to deploy (default: main). CI pushes <git sha> and `main`;
#               roll back by deploying an older sha.
#   --seed      run the (idempotent) seed after migrating
#   --no-pull   use an image already on this machine (local testing, or rollback when
#               ECR is unreachable)
#   --baseline  run baseline.js before migrate: the one-time v3 cutover on a database
#               that still has the v2 (Prisma) migrations. Idempotent.
#
# Config (environment variables):
#   ECR_REGISTRY  <account>.dkr.ecr.<region>.amazonaws.com (required unless --no-pull
#                 with IMAGE_REPO set)
#   IMAGE_REPO    default: $ECR_REGISTRY/lwc-data-server
#   ENV_FILE      default: .env at the repo root (one level above this script)
#   AWS_REGION    default: AWS_REGION from ENV_FILE
#   HOST_PORT     default: 3001 (nginx proxies to 127.0.0.1:$HOST_PORT)
#
# Migrations are not rolled back: if the new container fails its health check, the
# previous one is restarted against the already-migrated schema (same as before).
#
# The v3 cutover is the exception: a database still on the Prisma (v2) migrations
# must be baselined once before the first v3 deploy, or the migrate step fails on
# "schema already exists" (Step 4 of .claude/notes/stack-migration-plan.md). Run
# the first v3 deploy with --baseline, which does that before migrate:
#   ./scripts/deploy.sh --baseline <sha>
# and the v2 container can't run against the migrated schema, so roll back from the
# RDS snapshot, not by redeploying an older image. Runbook:
# .claude/notes/step5-switchover.md.
#
# ---------------------------------------------------------------------------------
# One-time setup (AWS + server)
# ---------------------------------------------------------------------------------
# AWS:
#   1. ECR repo:  aws ecr create-repository --repository-name lwc-data-server
#      Lifecycle policy keeping the last 10 images:
#        aws ecr put-lifecycle-policy --repository-name lwc-data-server \
#          --lifecycle-policy-text '{"rules":[{"rulePriority":1,"description":"keep last 10",
#          "selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},
#          "action":{"type":"expire"}}]}'
#   2. GitHub OIDC provider in IAM (token.actions.githubusercontent.com, audience
#      sts.amazonaws.com), and a push role whose trust policy only allows
#      sub = repo:terrisbecker/lwc-data-server:ref:refs/heads/main, with ECR push
#      permissions on that repo (+ ecr:GetAuthorizationToken).
#   3. GitHub repo variables: AWS_ECR_PUSH_ROLE_ARN, AWS_REGION.
#   4. EC2 instance role: attach AmazonEC2ContainerRegistryReadOnly (S3 access stays as is).
#   5. Let containers reach instance metadata (IMDSv2) for the role credentials:
#        aws ec2 modify-instance-metadata-options --instance-id <id> \
#          --http-put-response-hop-limit 2 --http-tokens required
#
# Server:
#   6. Install Docker and enable it at boot (Amazon Linux 2023):
#        sudo dnf install -y docker && sudo systemctl enable --now docker
#        sudo usermod -aG docker "$USER"   # then log out and back in
#   7. Keep .env where ENV_FILE points. nginx is unchanged (proxies to 127.0.0.1:3001).
#   8. Cutover from PM2: run this script once; when healthy:
#        pm2 delete lwc-data-server && pm2 save && pm2 unstartup   # follow its printed command
#      then free disk: rm -rf node_modules dist generated in the old checkout.
#   9. The image verifies the RDS certificate with the CA bundle it ships
#      (DATABASE_SSL_CA=/app/certs/rds-global-bundle.pem). Don't set DATABASE_SSL=false
#      in the prod .env.
# ---------------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NAME=lwc-data-server
PREV_NAME="${NAME}-prev"

RUN_SEED=false
RUN_BASELINE=false
PULL=true
TAG=main
usage() { echo "Usage: ./scripts/deploy.sh [--seed] [--no-pull] [--baseline] [TAG]"; }
for arg in "$@"; do
  case "$arg" in
    --seed) RUN_SEED=true ;;
    --baseline) RUN_BASELINE=true ;;
    --no-pull) PULL=false ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; usage >&2; exit 1 ;;
    *) TAG="$arg" ;;
  esac
done

ENV_FILE="${ENV_FILE:-$SCRIPT_DIR/../.env}"
[ -f "$ENV_FILE" ] || { echo "No env file at $ENV_FILE (set ENV_FILE)" >&2; exit 1; }
ENV_FILE="$(cd "$(dirname "$ENV_FILE")" && pwd)/$(basename "$ENV_FILE")"
HOST_PORT="${HOST_PORT:-3001}"
if [ -z "${AWS_REGION:-}" ]; then
  AWS_REGION="$(grep -E '^AWS_REGION=' "$ENV_FILE" | cut -d= -f2 | tr -d '[:space:]"' || true)"
fi

if [ -z "${IMAGE_REPO:-}" ]; then
  [ -n "${ECR_REGISTRY:-}" ] || { echo "Set ECR_REGISTRY (or IMAGE_REPO)" >&2; exit 1; }
  IMAGE_REPO="$ECR_REGISTRY/$NAME"
fi
IMAGE="$IMAGE_REPO:$TAG"

echo "==> Deploying $IMAGE ($(date))"

if [ "$PULL" = true ]; then
  echo "==> ECR login + pull"
  aws ecr get-login-password --region "$AWS_REGION" \
    | docker login --username AWS --password-stdin "${IMAGE_REPO%%/*}" >/dev/null
  docker pull "$IMAGE"
fi
NEW_ID="$(docker image inspect -f '{{.Id}}' "$IMAGE")"

# A leftover -prev container means an earlier deploy died mid-swap. The running
# container (if any) is the one to keep, so drop the leftover.
docker rm -f "$PREV_NAME" >/dev/null 2>&1 || true
PREV_ID=""
if docker container inspect "$NAME" >/dev/null 2>&1; then
  PREV_ID="$(docker container inspect -f '{{.Image}}' "$NAME")"
fi

run_once() { docker run --rm --env-file "$ENV_FILE" "$IMAGE" "$@"; }

if [ "$RUN_BASELINE" = true ]; then
  echo "==> baseline"             # one-time v2 -> v3 cutover; idempotent
  run_once node dist/scripts/baseline.js
fi

echo "==> migrate"                # idempotent; all pending migrations in one transaction
run_once node dist/scripts/migrate.js

if [ "$RUN_SEED" = true ]; then
  echo "==> seed"                  # idempotent
  run_once node dist/scripts/seed.js
fi

echo "==> Swap container"
if [ -n "$PREV_ID" ]; then
  docker stop "$NAME" >/dev/null
  docker rename "$NAME" "$PREV_NAME"
fi
# -e PORT comes after --env-file so it wins: the port mapping below assumes 3001.
docker run -d --name "$NAME" \
  --restart unless-stopped \
  --env-file "$ENV_FILE" -e PORT=3001 \
  -p "127.0.0.1:${HOST_PORT}:3001" \
  --memory 512m \
  --log-opt max-size=10m --log-opt max-file=3 \
  "$IMAGE" >/dev/null

echo "==> Health check http://127.0.0.1:${HOST_PORT}/health"
healthy=false
for _ in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:${HOST_PORT}/health" >/dev/null 2>&1; then
    healthy=true; break
  fi
  sleep 1
done

if [ "$healthy" = true ]; then
  docker rm "$PREV_NAME" >/dev/null 2>&1 || true
  # Disk is tight: keep only the new image and the one it replaced (fast local rollback
  # with --no-pull); older versions stay in ECR.
  for id in $(docker images --no-trunc -q "$IMAGE_REPO" | sort -u); do
    if [ "$id" != "$NEW_ID" ] && [ "$id" != "$PREV_ID" ]; then
      docker rmi -f "$id" >/dev/null 2>&1 || true
    fi
  done
  docker image prune -f >/dev/null
  echo "==> Healthy. Deployed $IMAGE ($NEW_ID)."
  exit 0
fi

echo "Health check failed after 15s — recent logs:" >&2
docker logs --tail 30 "$NAME" >&2 || true
docker rm -f "$NAME" >/dev/null
if [ -n "$PREV_ID" ]; then
  echo "==> Rolling back to the previous container ($PREV_ID)" >&2
  docker rename "$PREV_NAME" "$NAME"
  docker start "$NAME" >/dev/null
  for _ in $(seq 1 15); do
    if curl -fsS "http://127.0.0.1:${HOST_PORT}/health" >/dev/null 2>&1; then
      echo "==> Previous container is healthy again." >&2
      exit 1
    fi
    sleep 1
  done
  echo "!! Previous container did not come back healthy either. Check: docker logs $NAME" >&2
fi
exit 1
