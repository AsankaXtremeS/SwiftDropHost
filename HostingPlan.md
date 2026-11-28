# SwiftDrop: hosting plan for a single AWS EC2 instance

Goal: run the whole SwiftDrop stack (React frontend, Spring Boot backend, PostgreSQL, RabbitMQ, Redis)
on **one EC2 instance** with Docker Compose, behind HTTPS on a real domain.

The plan reuses what the repo already has: `docker-compose.yml`, the two Dockerfiles, `frontend/nginx.conf`,
and the CI job that publishes images to GHCR. Kubernetes/Helm (`infra/`) is **not** used here.

---

## 1. Target architecture

```
Internet
   │  443 (HTTPS) / 80 (redirect only)
   ▼
┌──────────────────────────── EC2 (Ubuntu 24.04, t3.medium) ─────────────────────────────┐
│  Docker Compose project "swiftdrop"  (one private Docker network)                       │
│                                                                                         │
│  caddy :80/:443  ── automatic Let's Encrypt certificate                                  │
│     │                                                                                   │
│     ▼                                                                                   │
│  frontend (nginx :80)  ── serves the React build                                        │
│     │  /api/*  (REST + SSE live tracking streams)                                        │
│     ▼                                                                                   │
│  backend (Spring Boot :8080)                                                            │
│     ├── postgres :5432   volume postgres_data                                           │
│     ├── rabbitmq :5672   volume rabbitmq_data                                           │
│     ├── redis    :6379   volume redis_data                                              │
│     ├── mailpit  :1025   (kept only because backend depends_on it; not used for sending) │
│     └── /data/proofs     volume proofs_data  (courier proof-of-delivery photos)          │
│                                                                                         │
│  Only caddy publishes ports. Nothing else is reachable from outside the instance.        │
└─────────────────────────────────────────────────────────────────────────────────────────┘
        │ outbound: Gmail SMTP 587, Google JWKS, webhook targets, optional AI providers
```

---

## 2. Issues found in the project (must read before hosting)

The current `docker-compose.yml` + `.env.example` are built for **local development**. Started as-is on a
public server, they are insecure and several features break. Each issue below has a fix in section 4.

### Critical (security)

| # | Issue | Where | Why it matters on EC2 | Fix |
|---|-------|-------|-----------------------|-----|
| C1 | **Every service publishes its port to the host**: 5432, 5672, 15672, 6379, 1025, 8025, 8080, 3000 | `docker-compose.yml` `ports:` | Docker writes its own iptables rules and **bypasses `ufw`**. Only the AWS Security Group protects them. One SG mistake exposes the database, Redis (sessions) and the RabbitMQ UI to the internet. | Prod override removes all published ports except Caddy's (4.3) |
| C2 | **Backend runs with the `dev` profile by default** (`${SPRING_PROFILES_ACTIVE:-dev}`) | `docker-compose.yml`, `.env.example` | The dev profile turns on Swagger UI and public API docs, full health details, DEBUG logging, **dev demo endpoints** (`DevTrackingController`, `DevCourierDemoController`), **demo seed data** (`DevServiceAreaSeeder`) and **`webhooks.allow-private-hosts: true`**. | Set `SPRING_PROFILES_ACTIVE=prod` (4.2) |
| C3 | Webhook SSRF: with the dev profile, merchant webhooks may target private addresses, including the **EC2 metadata service `169.254.169.254`** | `application-dev.yml` | A merchant could register a webhook pointing at the metadata service or at `postgres`/`redis` inside the Docker network. | C2 fix (profile not `dev`) + `WEBHOOK_ALLOW_PRIVATE_HOSTS=false` + IMDSv2 required with hop limit 1 (3.1) |
| C4 | **Placeholder secrets** in `.env.example` (`swiftdrop_local_dev`, `local-dev-only-jwt-secret...`, `ADMIN_PASSWORD=change-me-admin-2026`) | `.env.example` | Anyone who has seen the repo knows them. The admin account is re-synced to `ADMIN_EMAIL`/`ADMIN_PASSWORD` on every startup. | Generate new values (4.2) |
| C5 | Empty `SPRING_PROFILES_ACTIVE=` does **not** turn dev off | `docker-compose.yml` uses `:-` | `${VAR:-dev}` treats an empty value as unset, so it still becomes `dev`. | Use an explicit non-dev value: `prod` (no `application-prod.yml` is needed) |

### High (features break)

| # | Issue | Where | Effect | Fix |
|---|-------|-------|--------|-----|
| H1 | **Proof-of-delivery photos cannot be saved and are not persisted** | `LocalFileProofStorage` defaults to `./data/proofs` = `/app/data/proofs`; `/app` is owned by root, the app runs as user `swiftdrop`; compose has no volume for it | Courier "deliver with photo" fails (the app only logs a warning at startup). Even if it could write, photos would vanish on every container recreate. | Volume at `/data/proofs`, `PROOF_STORAGE_DIR=/data/proofs`, owned by the `swiftdrop` user (4.1, 4.3) |
| H2 | **Session cookie is `Secure`** (`AUTH_COOKIE_SECURE=true`) | `application.yml` | Over plain `http://<ec2-ip>` the browser drops the cookie: users are signed out on every page refresh. | Serve over HTTPS on a domain (Caddy). Do not "fix" by setting it to false. |
| H3 | `VITE_USE_MOCK_API=true` in `.env.example` is baked into the frontend build | `docker-compose.yml` build arg, `frontend/Dockerfile` | If you copy `.env.example` to `.env` and build, production shows **sample data** for booking, pricing and parcel screens. | Use the CI images (built with `false`) or set `VITE_USE_MOCK_API=false` before building |
| H4 | **Env vars set in `.env` are silently ignored** unless listed in compose's `backend.environment` | `docker-compose.yml` | Not passed today: `WEBHOOK_ALLOW_PRIVATE_HOSTS`, `PROOF_STORAGE_DIR`, `JAVA_OPTS`, `EMAIL_VERIFICATION_EXPIRY`, `SPRING_FLYWAY_OUT_OF_ORDER`. | Add them in the prod override (4.3) |
| H5 | **JVM can take 75% of the whole instance's RAM** | `backend/Dockerfile` `-XX:MaxRAMPercentage=75.0`, no `mem_limit` in compose | Without a container limit, 75% means 75% of the host. Postgres, RabbitMQ and Redis then get OOM-killed under load. | `mem_limit` on every service (4.3) |
| H6 | **Flyway `out-of-order` is only on in the dev profile** | `application-dev.yml` | The team creates migrations in parallel (`V6_003`, `V7_002`, `V10_001`...). If a lower version (e.g. `V8_001`) is merged after `V10_001` is already applied in production, the backend **refuses to start** (validation error). | `SPRING_FLYWAY_OUT_OF_ORDER=true` in prod, or agree to never merge a version lower than the latest applied |
| H7 | **AI assistant keys use different env names outside the dev profile** | `application-dev.yml` maps `SWIFTDROP_ASSISTANT_API_KEY`; the Helm chart uses `SWIFTDROP_ASSISTANT_APIKEY` | Without the dev profile, the compose names (`..._API_KEY`, `..._BASE_URL`, `..._OPENROUTER_API_KEY`, `..._GROK_API_KEY`) may not bind and the assistant falls back to offline "rules" mode. | Use the Helm-style names (`SWIFTDROP_ASSISTANT_APIKEY`, `SWIFTDROP_ASSISTANT_BASEURL`, `SWIFTDROP_ASSISTANT_OPENROUTER_APIKEY`, `SWIFTDROP_ASSISTANT_GROK_APIKEY`) and check the assistant after deploy |
| H8 | **CORS and email links point at localhost** | `FRONTEND_URL`, `FRONTEND_BASE_URL` | Password reset, email verification and merchant approval emails link to `http://localhost:3000`. | Set both to `https://<your-domain>` |
| H9 | **Google sign-in origin** | Google Cloud Console | The button fails on the new domain until it is an Authorized JavaScript origin. | Add `https://<your-domain>` to the OAuth client |

### Medium (operations)

| # | Issue | Effect | Fix |
|---|-------|--------|-----|
| M1 | CI images are built for **amd64 only** (`docker/build-push-action` without `platforms`) | They will not run on Graviton (`t4g`) instances. | Use an x86 instance (`t3`/`t3a`), or add `platforms: linux/amd64,linux/arm64` to CI |
| M2 | CI publishes images **only on push to `main`** | Work merged into `development` is not deployable from GHCR. | Merge to `main` to release, or build on the instance (5.2) |
| M3 | Building both images on the instance needs a lot of RAM (Maven + Vite) | A 2 GB instance can freeze during `docker compose build`. | Prefer pulling CI images; if building on the box, use t3.medium + 2 GB swap |
| M4 | Docker logs are unbounded (`json-file` driver default) | The disk slowly fills up. | Log rotation in `/etc/docker/daemon.json` (3.3) |
| M5 | No backups exist | Losing the instance or volume loses all parcels, users and photos. | EBS snapshots via Data Lifecycle Manager + nightly `pg_dump` to S3 (section 7) |
| M6 | `frontend/nginx.conf` sets `X-Forwarded-Proto $scheme` | Behind Caddy, nginx overwrites `https` with `http`. Current code only uses the client IP (`X-Forwarded-For`, which works), so this is harmless today, but anything that later builds absolute URLs from the request will produce `http://`. | Optional: forward `$http_x_forwarded_proto` instead (4.4) |
| M7 | nginx default `client_max_body_size` is 1 MB; Spring's default multipart file limit is also 1 MB, while the backend accepts proof photos up to 5 MB | The courier app resizes photos to 1600 px JPEG first, so they are usually below 1 MB, but a large one fails with 413. | `client_max_body_size 6m;` in nginx and `SPRING_SERVLET_MULTIPART_MAX_FILE_SIZE=5MB` (4.3, 4.4) |
| M8 | Gmail SMTP limits (about 500 mails/day for a normal account) | Fine for a demo or pilot; not for real traffic. | Later: Amazon SES on port 587 (just change the `MAIL_*` values) |
| M9 | Mailpit is still in the stack because `backend` has `depends_on: mailpit` | Harmless if not published, wastes about 30 MB. | Keep it unpublished (4.3); remove later together with the `depends_on` |

What is already fine: Flyway owns the schema (`ddl-auto: validate`), the backend runs as a non-root user, health checks
exist for every service, `server.forward-headers-strategy: native` gives correct client IPs for the rate limits behind
two proxies, SSE streams send `X-Accel-Buffering: no` and a heartbeat (25 s) below nginx's 60 s timeout, Redis uses AOF,
errors never include stack traces, and logs mask personal data.

---

## 3. AWS setup

### 3.1 EC2 instance

| Setting | Value |
|---------|-------|
| Region | `ap-south-1` (Mumbai): closest to Sri Lanka |
| AMI | Ubuntu Server 24.04 LTS, **x86_64** (see M1) |
| Type | **t3.medium** (2 vCPU, 4 GB) minimum. t3.large (8 GB) if you also build images on it or expect real traffic |
| Storage | 30 GB **gp3**, encrypted, "Delete on termination" **off** |
| Key pair | New ED25519 key, kept only on your machine |
| IMDS | **IMDSv2 required**, hop limit **1** (containers cannot reach instance credentials) |
| IAM role | Only if you use the S3 backup (section 7): `s3:PutObject` on the backup bucket |
| Elastic IP | Allocate one and associate it, so the IP survives stop/start (your DNS points at it) |

### 3.2 Security Group

| Type | Port | Source |
|------|------|--------|
| SSH | 22 | **Your IP only** (`x.x.x.x/32`), or close it and use SSM Session Manager |
| HTTP | 80 | 0.0.0.0/0, ::/0 (Let's Encrypt challenge + redirect to HTTPS) |
| HTTPS | 443 | 0.0.0.0/0, ::/0 |

Nothing else. Never open 5432, 6379, 5672, 15672, 8025 or 8080. For the RabbitMQ or Mailpit UI, use an SSH tunnel (section 8).

### 3.3 Prepare the instance

```bash
ssh -i swiftdrop.pem ubuntu@<elastic-ip>

sudo apt update && sudo apt -y upgrade
sudo timedatectl set-timezone Asia/Colombo        # host only; the app stores UTC

# Docker Engine + Compose plugin (official repository)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && newgrp docker
docker compose version

# Log rotation for all containers (M4)
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "5" } }
EOF
sudo systemctl restart docker

# 2 GB swap: a safety net on a 4 GB box
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Automatic security updates
sudo apt -y install unattended-upgrades && sudo dpkg-reconfigure -f noninteractive unattended-upgrades
```

### 3.4 Domain and DNS

1. Buy or use a domain (Route 53 or any registrar).
2. Create an **A record**: `swiftdrop.<your-domain>` → Elastic IP.
3. Wait until `dig +short swiftdrop.<your-domain>` returns the Elastic IP **before** starting Caddy,
   otherwise the Let's Encrypt certificate request fails (and repeated failures hit rate limits).

No domain yet? `swiftdrop.<elastic-ip-with-dashes>.sslip.io` resolves to your IP and Caddy can get a
certificate for it. Fine for a demo, not for production.

---

## 4. Changes needed

### 4.1 Code change: make the proofs folder writable (fixes H1)

`backend/Dockerfile`, runtime stage, before `USER swiftdrop`:

```dockerfile
RUN mkdir -p /data/proofs && chown swiftdrop:swiftdrop /data/proofs
```

A new named volume mounted at `/data/proofs` copies this ownership on first use. Commit it through a normal PR so
the CI images include it.

Workaround without rebuilding (run once, after the volume exists):

```bash
docker compose run --rm --user root --entrypoint sh backend -c 'chown -R swiftdrop:swiftdrop /data/proofs'
```

### 4.2 Production `.env` on the server (never committed)

Generate every secret on the server: `openssl rand -base64 48`.

```dotenv
# ---------- Spring ----------
SPRING_PROFILES_ACTIVE=prod                 # anything but "dev" (C2, C5)

# ---------- PostgreSQL ----------
POSTGRES_DB=swiftdrop
POSTGRES_USER=swiftdrop
POSTGRES_PASSWORD=<openssl rand -base64 32>

# ---------- RabbitMQ ----------
RABBITMQ_USER=swiftdrop
RABBITMQ_PASSWORD=<openssl rand -base64 32>

# ---------- Redis ----------
REDIS_PASSWORD=<openssl rand -hex 32>       # hex: no characters that need quoting in redis-cli

# ---------- Auth ----------
JWT_SECRET=<openssl rand -base64 48>
JWT_EXPIRY=900
API_KEY_PEPPER=<openssl rand -base64 48>    # changing it later invalidates every merchant API key
WEBHOOK_SECRET_KEY=<openssl rand -base64 48># changing it later breaks stored webhook secrets
WEBHOOK_ALLOW_PRIVATE_HOSTS=false
AUTH_COOKIE_SECURE=true
RATE_LIMIT_ENABLED=true
ADMIN_EMAIL=<real admin email>
ADMIN_PASSWORD=<long random password>
ADMIN_FULL_NAME=SwiftDrop Admin
GOOGLE_CLIENT_ID=<web client id, or empty to hide the Google button>

# ---------- Mail (Gmail app password) ----------
MAIL_HOST=smtp.gmail.com
MAIL_PORT=587
MAIL_SMTP_AUTH=true
MAIL_STARTTLS=true
MAIL_USERNAME=<gmail address>
MAIL_PASSWORD=<16-character app password, no spaces>
MAIL_FROM=<same gmail address>
MAIL_FROM_NAME=SwiftDrop

# ---------- Public URL (H8) ----------
FRONTEND_URL=https://swiftdrop.<your-domain>
FRONTEND_BASE_URL=https://swiftdrop.<your-domain>
PUBLIC_HOST=swiftdrop.<your-domain>         # used by the Caddyfile

# ---------- Frontend build (only when building on the server) ----------
VITE_USE_MOCK_API=false                     # H3

# ---------- Images (when pulling from GHCR) ----------
IMAGE_TAG=latest                            # or sha-<commit> to pin a release

# ---------- AI assistant (optional, H7: note the names) ----------
# SWIFTDROP_ASSISTANT_PROVIDER=gemini
# SWIFTDROP_ASSISTANT_APIKEY=
# SWIFTDROP_ASSISTANT_MODEL=
# SWIFTDROP_ASSISTANT_OPENROUTER_APIKEY=
# SWIFTDROP_ASSISTANT_GROK_APIKEY=
# SWIFTDROP_ASSISTANT_GROK_MODEL=
```

```bash
chmod 600 .env
```

### 4.3 New file: `docker-compose.prod.yml` (safe to commit, holds no secrets)

Layered on top of the existing `docker-compose.yml`, so local development is unchanged.
`!reset` / `!override` need Docker Compose 2.24 or newer (already used in `docker-compose.dev.yml`).

```yaml
# Production on one host:
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
# Only Caddy publishes ports (80/443). Everything else stays on the private Docker network.

services:
  postgres:
    ports: !reset []
    mem_limit: 768m

  rabbitmq:
    ports: !reset []
    mem_limit: 512m

  redis:
    ports: !reset []
    mem_limit: 256m

  mailpit:
    ports: !reset []
    mem_limit: 64m

  backend:
    image: ghcr.io/dinithrathnayaka23/swiftdrop-backend:${IMAGE_TAG:-latest}
    build: !reset null
    ports: !reset []
    mem_limit: 1536m                 # JVM heap = 75% of this (H5)
    environment:
      SPRING_PROFILES_ACTIVE: ${SPRING_PROFILES_ACTIVE:?set SPRING_PROFILES_ACTIVE=prod}
      WEBHOOK_ALLOW_PRIVATE_HOSTS: "false"
      PROOF_STORAGE_DIR: /data/proofs
      SPRING_FLYWAY_OUT_OF_ORDER: "true"                 # H6
      SPRING_SERVLET_MULTIPART_MAX_FILE_SIZE: 5MB        # M7
      SPRING_SERVLET_MULTIPART_MAX_REQUEST_SIZE: 6MB
      SWIFTDROP_ASSISTANT_APIKEY: ${SWIFTDROP_ASSISTANT_APIKEY:-}
      SWIFTDROP_ASSISTANT_OPENROUTER_APIKEY: ${SWIFTDROP_ASSISTANT_OPENROUTER_APIKEY:-}
      SWIFTDROP_ASSISTANT_GROK_APIKEY: ${SWIFTDROP_ASSISTANT_GROK_APIKEY:-}
    volumes:
      - proofs_data:/data/proofs

  frontend:
    image: ghcr.io/dinithrathnayaka23/swiftdrop-frontend:${IMAGE_TAG:-latest}
    build: !reset null
    ports: !reset []
    mem_limit: 128m

  caddy:
    image: caddy:2.10-alpine
    restart: unless-stopped
    environment:
      PUBLIC_HOST: ${PUBLIC_HOST:?set PUBLIC_HOST in .env}
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./deploy/Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    mem_limit: 128m
    depends_on:
      frontend:
        condition: service_healthy

volumes:
  proofs_data:
  caddy_data:
  caddy_config:
```

To **build on the server instead of pulling** (M2/M3), drop the `image:` and `build: !reset null` lines of
`backend` and `frontend`, and make sure `.env` has `VITE_USE_MOCK_API=false`.

Memory budget on t3.medium (4 GB): backend 1.5 GB, postgres 768 MB, rabbitmq 512 MB, redis 256 MB,
the rest about 300 MB, which leaves about 700 MB for the OS. RabbitMQ's memory alarm is relative to its limit.

### 4.4 New file: `deploy/Caddyfile`

```caddyfile
{$PUBLIC_HOST} {
    encode zstd gzip

    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        X-Frame-Options "DENY"
        -Server
    }

    # The frontend nginx serves the SPA and proxies /api (REST + SSE) to the backend.
    # Caddy flushes text/event-stream responses immediately, so live tracking works.
    reverse_proxy frontend:80
}
```

Caddy gets and renews the Let's Encrypt certificate by itself and redirects HTTP to HTTPS.

Optional `frontend/nginx.conf` changes (M6, M7), committed through a PR:

```nginx
server {
    client_max_body_size 6m;
    ...
    location /api/ {
        ...
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;   # keep "https" from Caddy
```

(With that change, a request that reaches nginx without Caddy has no proto header; that only happens locally.)

---

## 5. First deployment

### 5.1 Get the code and config on the server

```bash
git clone https://github.com/dinithrathnayaka23/swiftdrop.git /opt/swiftdrop
cd /opt/swiftdrop
git checkout main
# add docker-compose.prod.yml and deploy/Caddyfile (from the repo once committed, or copy them now)
nano .env && chmod 600 .env           # contents from 4.2
```

### 5.2 Images

**Option A, recommended: pull from GHCR** (built by CI on every push to `main`, with `VITE_USE_MOCK_API=false`).
If the packages are private, create a GitHub token with only `read:packages`:

```bash
echo <token> | docker login ghcr.io -u <github-username> --password-stdin
docker compose -f docker-compose.yml -f docker-compose.prod.yml pull
```

**Option B: build on the server** (t3.medium + swap, 10 to 15 minutes the first time):

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml build
```

### 5.3 Start

```bash
alias dc='docker compose -f docker-compose.yml -f docker-compose.prod.yml'   # add to ~/.bashrc
dc up -d
dc ps                      # all "healthy"; backend takes about 60 s (Flyway runs on first start)
dc logs -f backend         # look for "Started SwiftdropApplication", no "not writable" warning
dc logs caddy | grep -i certificate
```

If you used the H1 workaround instead of the Dockerfile change, run it now, then `dc restart backend`.

### 5.4 Smoke test

| Check | Expected |
|-------|----------|
| `curl -I http://swiftdrop.<domain>` | 308 redirect to https |
| `https://swiftdrop.<domain>/api/v1/health` | 200 |
| `https://swiftdrop.<domain>/swagger-ui.html` | Not available (dev profile is off) |
| From your laptop: `nc -zv <elastic-ip> 5432` / `6379` / `8080` / `15672` | Connection refused or timed out |
| Admin sign-in at `/admin/login`, then refresh the page | Still signed in (Secure cookie works over HTTPS) |
| Customer sign-up | Verification email arrives, the link starts with `https://swiftdrop.<domain>` |
| Password reset | Email arrives, link works |
| Google sign-in (if enabled) | Works (origin added in Google Cloud Console) |
| Book a parcel | Real data, not sample data (mock API off) |
| Public tracking page, then change the parcel status as admin | Page updates live (SSE through Caddy and nginx) |
| Courier delivers with a photo | Succeeds; after `dc up -d --force-recreate backend` the photo still opens |
| Merchant webhook to `http://169.254.169.254/` or `http://postgres:5432` | Refused |
| Assistant (if keys are set) | Answers from the model, not the offline rules |

---

## 6. Updating a running deployment

```bash
cd /opt/swiftdrop
git pull                                   # compose files / Caddyfile changes
dc pull                                    # new images (Option A), or: dc build (Option B)
dc up -d                                   # recreates only what changed
dc ps && dc logs --tail=100 backend
docker image prune -f
```

- Flyway migrates the database when the backend starts. **Take a backup first** (section 7) when a release adds migrations.
- Expect about 60 seconds of downtime for the API while the backend restarts (one instance, no rolling update).
- Rollback: set `IMAGE_TAG=sha-<previous-commit>` in `.env`, then `dc up -d`. A migration that already ran is
  **not** undone; restore the backup if the old code can't work with the new schema.
- Optional later: a GitHub Actions job that SSHes in (or uses SSM) and runs the three commands above after `publish`.

---

## 7. Backups and recovery

| What | How | Keep |
|------|-----|------|
| Whole EBS volume (DB, Redis, RabbitMQ, proof photos) | **Data Lifecycle Manager** policy: daily snapshot of the instance's volume | 7 daily |
| PostgreSQL logical dump | Nightly cron to S3 (below) | 30 days (S3 lifecycle rule) |
| Proof photos | Included in the snapshot; optionally a weekly `tar` to S3 | 30 days |
| `.env` | Store a copy in AWS Secrets Manager or a password manager, **not** in git | n/a |

```bash
sudo apt -y install awscli
sudo tee /usr/local/bin/swiftdrop-backup >/dev/null <<'EOF'
#!/bin/sh
set -e
cd /opt/swiftdrop
. ./.env
f=/tmp/swiftdrop-$(date +%F).sql.gz
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > "$f"
aws s3 cp "$f" s3://<backup-bucket>/postgres/ && rm -f "$f"
EOF
sudo chmod 700 /usr/local/bin/swiftdrop-backup
echo '30 2 * * * root /usr/local/bin/swiftdrop-backup' | sudo tee /etc/cron.d/swiftdrop-backup
```

Restore test (do it once before going live):

```bash
gunzip -c swiftdrop-YYYY-MM-DD.sql.gz | dc exec -T postgres psql -U swiftdrop -d swiftdrop
```

Redis (sessions, rate limits) and RabbitMQ (in-flight events) need no separate backup. Losing Redis only signs everyone out.

---

## 8. Operations

| Task | Command |
|------|---------|
| Status | `dc ps` |
| Logs | `dc logs -f --tail=200 backend` |
| Restart one service | `dc restart backend` |
| Disk usage | `df -h && docker system df` |
| psql shell | `dc exec postgres psql -U swiftdrop -d swiftdrop` |
| RabbitMQ status | `dc exec rabbitmq rabbitmq-diagnostics status` |
| RabbitMQ / Mailpit UI | Temporarily add `127.0.0.1:15672:15672` (or `127.0.0.1:8025:8025`) to that service's ports, then `ssh -L 15672:127.0.0.1:15672 ubuntu@<ip>` and open `http://localhost:15672` |
| Rotate admin password | Change `ADMIN_PASSWORD` in `.env`, then `dc up -d backend` |

Monitoring (cheap and enough for one box):

- CloudWatch agent for memory and disk metrics (EC2 has CPU only by default), alarms at disk > 80% and memory > 90%.
- An EC2 **status check** alarm with the "recover instance" action.
- A free external uptime check on `https://swiftdrop.<domain>/api/v1/health`.
- AWS Budgets alert, for example at $50/month.

---

## 9. Estimated monthly cost (ap-south-1, on-demand, approximate)

| Item | Cost |
|------|------|
| t3.medium | about $33 |
| 30 GB gp3 | about $3 |
| Public IPv4 / Elastic IP | about $3.6 |
| EBS snapshots (incremental) | $1 to $3 |
| S3 backups | under $1 |
| Route 53 hosted zone (if used) | $0.50 + domain |
| **Total** | **about $40/month** (a 1-year Savings Plan cuts the instance by about 30 to 40%) |

---

## 10. Limits of a single instance

- **Single point of failure**: instance or AZ failure means downtime until it is recovered from a snapshot.
- **Downtime on every backend deploy** (about a minute).
- Live tracking streams are held in the backend's memory (`docs/realtime.md`), so one backend instance is
  actually the simplest correct setup today.
- Proof photos live on local disk; scaling out later needs S3 storage behind the existing `ProofStorage` interface.

Next step when it outgrows one box: RDS PostgreSQL, ElastiCache Redis, Amazon MQ, S3 for photos and SES for mail,
with the two app containers on ECS or the existing Helm chart on EKS.

---

## 11. Checklist

- [ ] PR: `backend/Dockerfile` creates `/data/proofs` owned by `swiftdrop` (4.1)
- [ ] PR: `docker-compose.prod.yml` and `deploy/Caddyfile` (4.3, 4.4)
- [ ] PR (optional): `frontend/nginx.conf` body size and forwarded proto (M6, M7)
- [ ] Merge to `main` so CI publishes the images
- [ ] EC2 t3.medium x86, IMDSv2 hop limit 1, Elastic IP, Security Group 22 (my IP) / 80 / 443
- [ ] Docker, log rotation, swap, unattended upgrades
- [ ] DNS A record resolves to the Elastic IP
- [ ] Production `.env` with fresh secrets, `SPRING_PROFILES_ACTIVE=prod`, https URLs, `chmod 600`
- [ ] Google OAuth origin added; Gmail app password created
- [ ] `dc pull && dc up -d`, every service healthy, certificate issued
- [ ] Smoke tests in 5.4 pass, including the port scan and the photo surviving a recreate
- [ ] DLM snapshot policy, nightly `pg_dump` to S3, restore tested once
- [ ] CloudWatch alarms, uptime check, budget alert
