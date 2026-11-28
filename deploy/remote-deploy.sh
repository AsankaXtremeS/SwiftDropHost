#!/bin/sh
# Runs ON THE SERVER, started by the GitHub Actions deploy workflow (.github/workflows/deploy.yml):
#   sh deploy/remote-deploy.sh <image-tag> <ghcr-owner>
# Can also be run by hand from the app folder, e.g. to roll back: sh deploy/remote-deploy.sh sha-1a2b3c4 <owner>
#
# 1. Points .env at the GHCR images with the given tag.
# 2. Checks .env (deploy/preflight.sh) and backs up the database.
# 3. Pulls the images and recreates what changed, then waits until everything is healthy.
# 4. If the new version doesn't come up, goes back to the previous tag and exits with an error.
set -eu

tag=${1:?usage: remote-deploy.sh <image-tag> <ghcr-owner>}
owner=$(printf '%s' "${2:?usage: remote-deploy.sh <image-tag> <ghcr-owner>}" | tr '[:upper:]' '[:lower:]')
app_dir=$(cd "$(dirname "$0")/.." && pwd)
cd "$app_dir"

log() { echo "==> $*"; }

if [ ! -f .env ]; then
    echo "No $app_dir/.env. Create it once: cp deploy/env.production.example .env && chmod 600 .env (see deploy/README.md)"
    exit 1
fi

# Sets KEY=VALUE in .env, replacing an existing line or appending one.
set_env() {
    if grep -q "^$1=" .env; then
        sed -i "s|^$1=.*|$1=$2|" .env
    else
        printf '%s=%s\n' "$1" "$2" >> .env
    fi
}

previous_tag=$(sed -n 's/^IMAGE_TAG=//p' .env | tail -n 1)
set_env COMPOSE_FILE docker-compose.yml:docker-compose.prod.yml:docker-compose.ghcr.yml
set_env GHCR_OWNER "$owner"
set_env IMAGE_TAG "$tag"
chmod 600 .env

log "Checking .env"
sh deploy/preflight.sh .env

public_host=$(sed -n 's/^PUBLIC_HOST=//p' .env | tail -n 1)

healthy() {
    docker compose up -d --remove-orphans --wait --wait-timeout 300 &&
        curl -fsS --max-time 10 --resolve "$public_host:443:127.0.0.1" \
            "https://$public_host/api/v1/health" > /dev/null
}

# Backup before migrations run. Kept on the server: the 5 newest.
if [ -n "$(docker compose ps -q postgres 2>/dev/null)" ]; then
    mkdir -p backups && chmod 700 backups
    dump="backups/pre-deploy-$(date +%Y%m%d-%H%M%S)-$tag.sql"
    log "Backing up the database to $dump.gz"
    docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$dump"
    [ -s "$dump" ] || { echo "Database backup is empty, stopping."; exit 1; }
    gzip -f "$dump"
    ls -1t backups/pre-deploy-*.sql.gz | tail -n +6 | xargs -r rm -f
fi

log "Pulling images for $tag"
docker compose pull --quiet

log "Starting $tag"
if healthy; then
    # The Caddyfile may have changed; reloading is harmless when it didn't.
    docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile > /dev/null 2>&1 || true
    docker image prune -af --filter "until=168h" > /dev/null || true
    log "Deployed $tag"
    docker compose ps --format 'table {{.Service}}\t{{.Status}}'
    exit 0
fi

echo "!! $tag did not become healthy. Backend log:"
docker compose logs --tail=80 backend || true

if [ -n "$previous_tag" ] && [ "$previous_tag" != "$tag" ] && [ "$previous_tag" != "latest" ]; then
    log "Rolling back to $previous_tag"
    set_env IMAGE_TAG "$previous_tag"
    if healthy; then
        echo "!! Rolled back to $previous_tag. Note: database migrations from $tag are not undone."
    else
        echo "!! Rollback to $previous_tag is not healthy either. Check: docker compose ps; docker compose logs backend"
    fi
fi
exit 1
