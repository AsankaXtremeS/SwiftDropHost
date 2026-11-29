#!/bin/sh
# Checks the production .env before "docker compose up". Run from the repository root:
#   sh deploy/preflight.sh            (or: sh deploy/preflight.sh path/to/.env)
# Exits non-zero and lists every problem; prints nothing secret.

env_file=${1:-.env}
errors=0
warnings=0

fail() { echo "  ERROR  $1"; errors=$((errors + 1)); }
warn() { echo "  WARN   $1"; warnings=$((warnings + 1)); }

if [ ! -f "$env_file" ]; then
    echo "No $env_file. Create it: cp deploy/env.production.example .env"
    exit 1
fi

if grep -q "$(printf '\r')" "$env_file"; then
    fail "$env_file has Windows line endings (CRLF). Fix: sed -i 's/\\r\$//' $env_file"
fi

# Last value of KEY in the file (what Compose uses), without surrounding quotes.
get() {
    sed -n "s/^[[:space:]]*$1[[:space:]]*=//p" "$env_file" | tail -n 1 | sed "s/^[\"']//; s/[\"']\$//"
}

echo "Checking $env_file"

for key in POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD RABBITMQ_USER RABBITMQ_PASSWORD REDIS_PASSWORD \
    JWT_SECRET API_KEY_PEPPER WEBHOOK_SECRET_KEY ADMIN_EMAIL ADMIN_PASSWORD \
    MAIL_HOST MAIL_USERNAME MAIL_PASSWORD MAIL_FROM PUBLIC_HOST FRONTEND_URL FRONTEND_BASE_URL; do
    value=$(get "$key")
    if [ -z "$value" ]; then
        fail "$key is empty"
        continue
    fi
    case "$value" in
        *CHANGE_ME* | *change-me* | *replace-me* | *local-dev-only* | *swiftdrop_local_dev* | *example.com* | *your.address*)
            fail "$key still has a placeholder value" ;;
    esac
    case "$value" in
        *" #"*) fail "$key has ' #' in it, which Compose reads as the start of a comment; put comments on their own line" ;;
    esac
done

for key in JWT_SECRET API_KEY_PEPPER WEBHOOK_SECRET_KEY; do
    value=$(get "$key")
    [ -n "$value" ] && [ "${#value}" -lt 32 ] && fail "$key must be at least 32 characters (openssl rand -base64 48)"
done
for key in POSTGRES_PASSWORD RABBITMQ_PASSWORD REDIS_PASSWORD ADMIN_PASSWORD; do
    value=$(get "$key")
    [ -n "$value" ] && [ "${#value}" -lt 16 ] && fail "$key is shorter than 16 characters"
done

# Compose expands $VAR inside .env values, so a '$' silently changes the secret.
for key in JWT_SECRET API_KEY_PEPPER WEBHOOK_SECRET_KEY ADMIN_PASSWORD MAIL_PASSWORD; do
    case "$(get "$key")" in
        *\$*) fail "$key contains '\$', which Compose would expand; choose a value without it" ;;
    esac
done

# Characters that break the Redis start command or URLs.
for key in POSTGRES_PASSWORD RABBITMQ_PASSWORD REDIS_PASSWORD; do
    case "$(get "$key")" in
        *[\"\'\$\`\\\ ]*) fail "$key contains quotes, \$, backslash or spaces; use openssl rand -hex 32" ;;
    esac
done

host=$(get PUBLIC_HOST)
case "$host" in
    http://* | https://* | */*) fail "PUBLIC_HOST must be a bare host name like swiftdrop.example.org (no scheme, no slash)" ;;
esac
for key in FRONTEND_URL FRONTEND_BASE_URL; do
    value=$(get "$key")
    case "$value" in
        "https://$host" | "https://$host/") ;;
        *) fail "$key must be https://$host (is: $value)" ;;
    esac
done

case "$(get COMPOSE_FILE)" in
    *docker-compose.prod.yml*) ;;
    *) fail "COMPOSE_FILE must include docker-compose.prod.yml, otherwise every port is published and the dev profile runs" ;;
esac
case "$(get COMPOSE_FILE)" in
    *docker-compose.ghcr.yml*) [ -z "$(get GHCR_OWNER)" ] && fail "GHCR_OWNER is required with docker-compose.ghcr.yml" ;;
esac

case "$(get SPRING_PROFILES_ACTIVE)" in
    *dev*) fail "SPRING_PROFILES_ACTIVE contains dev; use prod" ;;
esac
[ "$(get VITE_USE_MOCK_API)" = "true" ] && warn "VITE_USE_MOCK_API=true is ignored in production (forced to false); remove it"
[ "$(get AUTH_COOKIE_SECURE)" = "false" ] && warn "AUTH_COOKIE_SECURE=false is ignored in production (forced to true); remove it"

case "$(get MAIL_HOST)" in
    mailpit | localhost) fail "MAIL_HOST=$(get MAIL_HOST) only works locally; use a real SMTP server" ;;
esac
if [ "$(get MAIL_HOST)" = "smtp.gmail.com" ]; then
    [ "$(get MAIL_USERNAME)" != "$(get MAIL_FROM)" ] && warn "With Gmail, MAIL_FROM should equal MAIL_USERNAME"
    case "$(get MAIL_PASSWORD)" in
        *" "*) fail "MAIL_PASSWORD contains spaces; paste the Gmail app password without them" ;;
    esac
fi

# A 2 GB instance can't hold the 4 GB defaults of docker-compose.prod.yml (the backend alone may take 1.5 GB).
mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null)
if [ -n "$mem_mb" ] && [ "$mem_mb" -lt 3500 ] && [ -z "$(get BACKEND_MEM_LIMIT)" ]; then
    warn "This server has ${mem_mb} MB of RAM: uncomment the 'Small instance' block of deploy/env.production.example in $env_file"
fi
if [ -n "$mem_mb" ] && [ "$mem_mb" -lt 3500 ] && ! awk 'NR > 1 { found = 1 } END { exit !found }' /proc/swaps 2>/dev/null; then
    warn "No swap on a ${mem_mb} MB server; add a 2 GB swap file (deploy/README.md, section 1)"
fi

perms=$(stat -c %a "$env_file" 2>/dev/null)
[ -n "$perms" ] && [ "$perms" != "600" ] && [ "$perms" != "400" ] && warn "$env_file is readable by other users; run: chmod 600 $env_file"

# DNS must point here before Caddy asks Let's Encrypt for a certificate.
if command -v getent >/dev/null 2>&1 && [ -n "$host" ]; then
    resolved=$(getent ahostsv4 "$host" 2>/dev/null | awk 'NR == 1 { print $1 }')
    if [ -z "$resolved" ]; then
        fail "$host does not resolve yet; create the DNS A record first (Let's Encrypt would fail)"
    else
        public_ip=$(curl -fsS --max-time 5 https://checkip.amazonaws.com 2>/dev/null | tr -d '[:space:]')
        if [ -n "$public_ip" ] && [ "$resolved" != "$public_ip" ]; then
            fail "$host resolves to $resolved but this server's public IP is $public_ip"
        fi
    fi
fi

echo
if [ "$errors" -gt 0 ]; then
    echo "$errors error(s), $warnings warning(s). Fix the errors before starting."
    exit 1
fi
echo "OK ($warnings warning(s)). Start with: docker compose up -d --build"
