# SwiftDrop: hosting plan for a single AWS EC2 instance

Goal: run the whole SwiftDrop stack (React frontend, Spring Boot backend, PostgreSQL, RabbitMQ, Redis)
on **one EC2 instance** with Docker Compose, behind HTTPS on a real domain.

The plan reuses what the repo already has: `docker-compose.yml`, the two Dockerfiles, `frontend/nginx.conf`,
and the CI job that publishes images to GHCR. Kubernetes/Helm (`infra/`) is **not** used here.

> Sized for a paid t3.medium (4 GB, about $40/month). For the **AWS Free Tier** (m7i-flex.large or t3.small,
> DuckDNS instead of a domain) see [deploy/FREE_TIER.md](deploy/FREE_TIER.md).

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
public server, they are insecure and several features break. Each issue below is fixed in the repository (section 4) or by a server step.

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
| M5 | No backups exist | Losing the instance or volume loses all parcels, users and photos. | EBS snapshots via Data Lifecycle Manager + nightly `pg_dump` to S3 (section 6) |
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
| IAM role | Only if you use the S3 backup (section 6): `s3:PutObject` on the backup bucket |
| Elastic IP | Allocate one and associate it, so the IP survives stop/start (your DNS points at it) |

### 3.2 Security Group

| Type | Port | Source |
|------|------|--------|
| SSH | 22 | 0.0.0.0/0 for the GitHub Actions deploy (key-only logins), see section 5 |
| HTTP | 80 | 0.0.0.0/0, ::/0 (Let's Encrypt challenge + redirect to HTTPS) |
| HTTPS | 443 | 0.0.0.0/0, ::/0 |

Nothing else. Never open 5432, 6379, 5672, 15672, 8025 or 8080. For the RabbitMQ UI, use an SSH tunnel (section 7).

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

## 4. Changes in the repository (done)

Every fix from section 2 that can live in the code is now in the repository, so the server only needs a `.env`:

| Issue | Fixed in |
|-------|----------|
| C1 ports | `docker-compose.prod.yml`: every `ports:` reset; only `caddy` publishes 80/443 (CI fails if anything else is published) |
| C2, C5 dev profile | `docker-compose.prod.yml` fixes `SPRING_PROFILES_ACTIVE: prod`, whatever `.env` says |
| C3 webhook SSRF | `WEBHOOK_ALLOW_PRIVATE_HOSTS: "false"` forced in prod (and now passed through, default `false`, in `docker-compose.yml`) |
| C4 secrets | `deploy/env.production.example` has only `CHANGE_ME`; `deploy/preflight.sh` refuses placeholders, short secrets, `$`/quotes |
| H1 proof photos | `backend/Dockerfile` creates `/data/proofs` owned by `swiftdrop` and sets `PROOF_STORAGE_DIR=/data/proofs`; `docker-compose.yml` mounts the `proofs_data` volume |
| H2 Secure cookie | HTTPS through Caddy (`deploy/caddy/Caddyfile`); `AUTH_COOKIE_SECURE: "true"` forced in prod |
| H3 mock API | Frontend build arg `VITE_USE_MOCK_API: "false"` forced in prod |
| H4 dropped env vars | `docker-compose.yml` now passes `WEBHOOK_ALLOW_PRIVATE_HOSTS`, `EMAIL_VERIFICATION_EXPIRY`, `JAVA_OPTS`, `PROOF_STORAGE_DIR`, `SWIFTDROP_ASSISTANT_TIMEOUT` |
| H5 memory | `mem_limit` on every service in prod; Redis also gets `--maxmemory 192mb` |
| H6 Flyway order | `application.yml`: `spring.flyway.out-of-order: true` for every profile |
| H7 assistant keys | The `SWIFTDROP_ASSISTANT_*` mapping moved from `application-dev.yml` to `application.yml`, so the compose names (`..._API_KEY`) work with any profile |
| H8 localhost links | `FRONTEND_URL` / `FRONTEND_BASE_URL` required in prod; preflight checks they equal `https://<PUBLIC_HOST>` |
| M6, M7 nginx | `frontend/nginx.conf`: keeps `X-Forwarded-Proto` from Caddy, `client_max_body_size 6m`, `gzip_proxied any`, `server_tokens off`; `application.yml`: multipart limit 5 MB / 6 MB |
| M9 Mailpit | Not started in prod (`profiles: [mailpit]`, backend no longer depends on it); real SMTP settings required |
| Merchant docs page | The curl example uses the site's own address instead of `localhost:8080`; the Swagger link is shown only in dev builds |

Still yours to do outside the repository: H9 (Google OAuth origin), the AWS setup (section 3) and backups (section 6).

`.env` on the server sets `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml`, so a plain `docker compose`
always includes the production override. Forgetting `-f docker-compose.prod.yml` (which would publish every port and
run the dev profile) is therefore not possible by accident.

## 5. Deployment and updates (GitHub Actions)

Step by step, including the AWS setup, the GitHub secrets, the smoke tests and rollbacks:
**[deploy/README.md](deploy/README.md)**.

How it works:

1. Every push to `main` runs CI (tests, image builds). The `publish` job pushes
   `ghcr.io/<owner>/swiftdrop-{backend,frontend}` with the tags `latest` and `sha-<commit>`.
2. The `deploy` job (`.github/workflows/deploy.yml`) connects over SSH with a deploy-only key and a pinned host key,
   copies the compose files and `deploy/` to `/opt/swiftdrop`, and logs the server in to GHCR with the run's own
   short-lived token.
3. `deploy/remote-deploy.sh` pins `IMAGE_TAG=sha-<commit>` in `.env`, runs `deploy/preflight.sh`, backs up the
   database, pulls, recreates, waits for every health check and the public health URL, and rolls back to the
   previous tag if the new one fails.

The server keeps only `.env`, the Docker volumes and the pre-deploy backups. Deploys never overlap and are never
cancelled halfway. Manual rollback: Actions > Deploy > Run workflow with `image_tag=sha-<previous-commit>`. A
migration that already ran is **not** undone; restore the pre-deploy backup if the old code can't work with the new
schema.

Because GitHub's runners use changing addresses, the Security Group allows SSH (22) from anywhere. Logins are
key-only. To narrow it later: let the workflow add its runner IP to the Security Group for the duration of the
run (AWS credentials through GitHub OIDC), or switch to SSM Session Manager.

Without GitHub: clone the repository on the server, set `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml`
and run `docker compose up -d --build`.

## 6. Backups and recovery

| What | How | Keep |
|------|-----|------|
| Whole EBS volume (DB, Redis, RabbitMQ, proof photos) | **Data Lifecycle Manager** policy: daily snapshot of the instance's volume | 7 daily |
| PostgreSQL logical dump | Nightly cron to S3 (below) | 30 days (S3 lifecycle rule) |
| Proof photos | Included in the snapshot; optionally a weekly `tar` to S3 | 30 days |
| `.env` | Store a copy in AWS Secrets Manager or a password manager, **not** in git | n/a |

```bash
sudo snap install aws-cli --classic          # Ubuntu 24.04 has no "awscli" apt package
sudo tee /usr/local/bin/swiftdrop-backup >/dev/null <<'EOF'
#!/bin/sh
# Nightly PostgreSQL dump to S3. Fails loudly (non-zero exit) instead of uploading an empty file.
set -eu
PATH=/usr/local/bin:/usr/bin:/bin:/snap/bin
cd /opt/swiftdrop
f=/tmp/swiftdrop-$(date +%F).sql
# Credentials come from the container's own environment; .env is not sourced (it isn't shell syntax).
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$f"
[ -s "$f" ] || { echo "empty dump" >&2; exit 1; }
gzip -f "$f"
aws s3 cp "$f.gz" s3://<backup-bucket>/postgres/
rm -f "$f.gz"
EOF
sudo chmod 700 /usr/local/bin/swiftdrop-backup
sudo /usr/local/bin/swiftdrop-backup          # run once by hand: it must finish without errors
echo '30 2 * * * root /usr/local/bin/swiftdrop-backup >> /var/log/swiftdrop-backup.log 2>&1' | sudo tee /etc/cron.d/swiftdrop-backup
```

Restore test (do it once before going live), into a scratch database so production is untouched:

```bash
docker compose exec postgres createdb -U swiftdrop restore_test
gunzip -c swiftdrop-YYYY-MM-DD.sql.gz | docker compose exec -T postgres psql -q -U swiftdrop -d restore_test
docker compose exec postgres psql -U swiftdrop -d restore_test -c 'select count(*) from users'
docker compose exec postgres dropdb -U swiftdrop restore_test
```

A real restore goes into an empty `swiftdrop` database with the backend stopped (`docker compose stop backend`).

Redis (sessions, rate limits) and RabbitMQ (in-flight events) need no separate backup. Losing Redis only signs everyone out.

---

## 7. Operations

| Task | Command |
|------|---------|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f --tail=200 backend` |
| Restart one service | `docker compose restart backend` |
| Disk usage | `df -h && docker system df` |
| psql shell | `docker compose exec postgres psql -U swiftdrop -d swiftdrop` |
| RabbitMQ status | `docker compose exec rabbitmq rabbitmq-diagnostics status` |
| RabbitMQ UI | `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' swiftdrop-rabbitmq-1`, then `ssh -L 15672:<that-ip>:15672 ubuntu@<ip>` and open `http://localhost:15672` (nothing is published) |
| Rotate admin password | Change `ADMIN_PASSWORD` in `.env`, then `docker compose up -d backend` |

Monitoring (cheap and enough for one box):

- CloudWatch agent for memory and disk metrics (EC2 has CPU only by default), alarms at disk > 80% and memory > 90%.
- An EC2 **status check** alarm with the "recover instance" action.
- A free external uptime check on `https://swiftdrop.<domain>/api/v1/health`.
- AWS Budgets alert, for example at $50/month.

---

## 8. Estimated monthly cost (ap-south-1, on-demand, approximate)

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

## 9. Limits of a single instance

- **Single point of failure**: instance or AZ failure means downtime until it is recovered from a snapshot.
- **Downtime on every backend deploy** (about a minute).
- Live tracking streams are held in the backend's memory (`docs/realtime.md`), so one backend instance is
  actually the simplest correct setup today.
- Proof photos live on local disk; scaling out later needs S3 storage behind the existing `ProofStorage` interface.

Next step when it outgrows one box: RDS PostgreSQL, ElastiCache Redis, Amazon MQ, S3 for photos and SES for mail,
with the two app containers on ECS or the existing Helm chart on EKS.

---

## 10. Checklist

- [x] `backend/Dockerfile` creates `/data/proofs` owned by `swiftdrop` (H1)
- [x] `docker-compose.prod.yml`, `deploy/caddy/Caddyfile`, `deploy/env.production.example`, `deploy/preflight.sh`
- [x] `frontend/nginx.conf` body size and forwarded proto (M6, M7); Spring multipart limits
- [x] Flyway out-of-order and assistant keys work with the `prod` profile (H6, H7)
- [ ] EC2 t3.medium x86, IMDSv2 hop limit 1, Elastic IP, Security Group 22 / 80 / 443
- [ ] Docker, log rotation, swap, unattended upgrades
- [ ] DNS A record resolves to the Elastic IP
- [ ] Production `.env` from `deploy/env.production.example`, `chmod 600`, `sh deploy/preflight.sh` says OK
- [ ] GitHub secrets `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`, `EC2_KNOWN_HOSTS`; deploy key in `authorized_keys`
- [ ] Google OAuth origin added; Gmail app password created
- [ ] Push to `main`: CI publishes and deploys, every service healthy, certificate issued
- [ ] Smoke tests in deploy/README.md pass, including the port scan and the photo surviving a recreate
- [ ] DLM snapshot policy, nightly `pg_dump` to S3, restore tested once
- [ ] CloudWatch alarms, uptime check, budget alert
