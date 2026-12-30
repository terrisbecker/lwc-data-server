#!/usr/bin/env bash
# v3 migration rehearsal (Step 4 of .claude/notes/stack-migration-plan.md).
#
# Runs on the prod server, against a TEMPORARY RDS instance restored from a snapshot,
# with the v3 image: precheck → fingerprint → baseline → migrate → fingerprint →
# diff, then starts the v3 app on 127.0.0.1:$REHEARSAL_PORT against the migrated DB
# for the smoke test and Schemathesis. Nothing touches the prod database: the script
# refuses to run if the rehearsal URL points at the host in the env file.
#
#   REHEARSAL_DATABASE_URL='postgresql://USER:PASS@<restored-endpoint>:5432/DB' \
#   IMAGE=lwc-data-server:v3-rehearsal \
#     ./v3-rehearse.sh
#
# Expects v3-precheck.sql and v3-fingerprint.sql next to this script (copy all three
# to the server). Results go to ./v3-rehearsal-<timestamp>/: counts and hashes only,
# no row data, so they can be attached to the PR.
#
# Config:
#   REHEARSAL_DATABASE_URL  required. The restored instance, never prod.
#   IMAGE                   required. The v3 image (docker load'ed, or from ECR).
#   ENV_FILE                default: .env at the repo root, as in deploy.sh (for
#                           AWS_REGION / S3_BUCKET_NAME; DATABASE_URL and JWT_SECRET
#                           are overridden).
#   REHEARSAL_PORT          default: 3099 (localhost only).
#   PSQL_IMAGE              default: postgres:16-alpine.
#   PGSSLMODE               default: verify-full (disable: local test against a plain
#                           Postgres, with DATABASE_SSL=false in ENV_FILE).
#
# Clean up afterwards: docker rm -f lwc-v3-rehearsal; docker rmi $IMAGE $PSQL_IMAGE;
# delete the RDS instance.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${REHEARSAL_DATABASE_URL:?Set REHEARSAL_DATABASE_URL (the restored instance)}"
: "${IMAGE:?Set IMAGE (the v3 image)}"
ENV_FILE="${ENV_FILE:-$SCRIPT_DIR/../.env}"
REHEARSAL_PORT="${REHEARSAL_PORT:-3099}"
PSQL_IMAGE="${PSQL_IMAGE:-postgres:16-alpine}"
NAME=lwc-v3-rehearsal

[ -f "$ENV_FILE" ] || { echo "No env file at $ENV_FILE (set ENV_FILE)" >&2; exit 1; }
for f in v3-precheck.sql v3-fingerprint.sql; do
  [ -f "$SCRIPT_DIR/$f" ] || { echo "Missing $SCRIPT_DIR/$f" >&2; exit 1; }
done

# host of a postgresql:// URL (credentials, port, path and query stripped)
url_host() { sed -E 's#^[a-z]+://([^@/]*@)?([^:/?]+).*#\2#' <<<"$1"; }
PROD_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2- | tr -d '"' || true)"
REHEARSAL_HOST="$(url_host "$REHEARSAL_DATABASE_URL")"
if [ -n "$PROD_URL" ] && [ "$(url_host "$PROD_URL")" = "$REHEARSAL_HOST" ]; then
  echo "REHEARSAL_DATABASE_URL points at the prod host ($REHEARSAL_HOST). Refusing." >&2
  exit 1
fi

OUT="$PWD/v3-rehearsal-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
echo "==> Rehearsing on $REHEARSAL_HOST with $IMAGE; results in $OUT"

# psql verifies the server certificate with the CA bundle the v3 image ships.
docker run --rm "$IMAGE" cat /app/certs/rds-global-bundle.pem > "$OUT/rds-ca.pem"
psql_file() {   # psql_file <sql file> [psql args...]  → stdout
  local file="$1"; shift
  docker run --rm -i -v "$OUT/rds-ca.pem:/ca.pem:ro" \
    -e PGSSLMODE="${PGSSLMODE:-verify-full}" -e PGSSLROOTCERT=/ca.pem \
    "$PSQL_IMAGE" psql "$REHEARSAL_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@" < "$file"
}
# The image's own scripts, pointed at the rehearsal DB (-e wins over --env-file).
run_once() {
  docker run --rm --env-file "$ENV_FILE" -e DATABASE_URL="$REHEARSAL_DATABASE_URL" "$IMAGE" "$@"
}

echo "==> precheck"
psql_file "$SCRIPT_DIR/v3-precheck.sql" > "$OUT/precheck.txt"

echo "==> fingerprint (v2)"
psql_file "$SCRIPT_DIR/v3-fingerprint.sql" -v V3_FP_ROWS=1 > "$OUT/fingerprint-before.txt"

echo "==> baseline + migrate"
run_once node dist/scripts/baseline.js 2>&1 | tee "$OUT/migrate.txt"
SECONDS=0
run_once node dist/scripts/migrate.js 2>&1 | tee -a "$OUT/migrate.txt"
echo "migrate took ${SECONDS}s" | tee -a "$OUT/migrate.txt"

echo "==> fingerprint (v3)"
psql_file "$SCRIPT_DIR/v3-fingerprint.sql" -v V3_FP_ROWS=1 > "$OUT/fingerprint-after.txt"
# Line 1 names the shape (v2 / v3); everything after it must match.
if diff <(tail -n +2 "$OUT/fingerprint-before.txt") <(tail -n +2 "$OUT/fingerprint-after.txt") \
     > "$OUT/fingerprint.diff"; then
  echo "    fingerprints identical"
else
  echo "    FINGERPRINTS DIFFER: see $OUT/fingerprint.diff" >&2
  exit 1
fi

echo "==> v3 app on 127.0.0.1:$REHEARSAL_PORT"
docker rm -f "$NAME" >/dev/null 2>&1 || true
# Its own JWT secret: tokens it mints must not be valid on prod, and vice versa.
docker run -d --name "$NAME" \
  -p "127.0.0.1:$REHEARSAL_PORT:3001" \
  --env-file "$ENV_FILE" -e PORT=3001 \
  -e DATABASE_URL="$REHEARSAL_DATABASE_URL" \
  -e JWT_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" \
  -e RATE_LIMIT_MAX=1000000 \
  "$IMAGE" >/dev/null
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$REHEARSAL_PORT/health" >/dev/null 2>&1; then
    curl -fsS "http://127.0.0.1:$REHEARSAL_PORT/v1/pmn-records?limit=1" >/dev/null
    echo "    healthy; GET /v1/pmn-records ok"
    cat <<EOF

Next, from your laptop:
  ssh -N -L $REHEARSAL_PORT:127.0.0.1:$REHEARSAL_PORT <server>
then follow "Smoke test + Schemathesis" in .claude/notes/step4-rehearsal.md
with B=http://localhost:$REHEARSAL_PORT.

Stop it afterwards: docker rm -f $NAME
EOF
    exit 0
  fi
  sleep 1
done
echo "v3 app did not become healthy:" >&2
docker logs "$NAME" >&2 || true
exit 1
