# Deploying SwiftDrop to AWS EC2 with GitHub Actions

The whole stack (Caddy, React/nginx, Spring Boot, PostgreSQL, RabbitMQ, Redis) runs on one EC2 instance with
Docker Compose. GitHub Actions tests every push. On `main` it publishes the images to GitHub Container
Registry (GHCR) and deploys them to the server over SSH. Background, AWS details, backups and costs:
[../HostingPlan.md](../HostingPlan.md).

> **AWS Free Tier, no domain?** Follow [FREE_TIER.md](FREE_TIER.md) instead: same pipeline on a free-plan instance
> (m7i-flex.large for a short demo, t3.small with smaller memory limits for months), a free DuckDNS host name,
> Windows (PowerShell) commands and a teardown checklist.

```
git push main ─▶ CI: tests ─▶ images ghcr.io/<owner>/swiftdrop-*:sha-<commit> ─▶ deploy over SSH
                                                                                     │
Internet ─443/80─▶ caddy ─▶ frontend (nginx: React app, /api proxy) ─▶ backend ─▶ postgres, rabbitmq, redis
```

| File | Purpose |
|------|---------|
| `../.github/workflows/ci.yml` | Tests, builds, publishes images on `main`, then calls the deploy |
| `../.github/workflows/deploy.yml` | Copies the compose files to the server and runs `remote-deploy.sh`; also a manual button for rollbacks |
| `remote-deploy.sh` | On the server: pins the image tag, checks `.env`, backs up the database, pulls, restarts, health check, rolls back on failure |
| `../docker-compose.prod.yml` | Production override: only Caddy publishes ports, `prod` profile, no mock data, memory limits, no Mailpit |
| `../docker-compose.ghcr.yml` | Uses the GHCR images instead of building |
| `caddy/Caddyfile` | HTTPS (automatic Let's Encrypt certificate), security headers, proxy to the frontend |
| `env.production.example` | Template for the server's `.env` |
| `preflight.sh` | Checks `.env` (placeholders, weak secrets, http URLs, DNS); run on every deploy |

## 1. AWS: the server (once)

EC2 console, **Launch instance**:

| Setting | Value |
|---------|-------|
| AMI | Ubuntu Server 24.04 LTS, **64-bit (x86)**; the CI images are amd64 only |
| Type | t3.medium (2 vCPU, 4 GB) or larger |
| Key pair | Your own key, for you to log in |
| Storage | 30 GB gp3, encrypted |
| Advanced > Metadata | IMDSv2 **required**, hop limit **1** |

Then:

- **Elastic IP**: allocate one and associate it with the instance.
- **Security Group** inbound: 80 and 443 from `0.0.0.0/0` and `::/0`; **22 from `0.0.0.0/0`**, because GitHub's
  runners connect from changing addresses. That is safe only with keys: password login is off on Ubuntu's EC2
  images, so keep it that way. Never open 5432, 6379, 5672, 15672, 8080.
- **DNS**: an `A` record `<your-domain>` → the Elastic IP. Check with `dig +short <your-domain>`.
  No domain yet? `<elastic-ip-with-dashes>.sslip.io` works for a demo.

Log in (`ssh -i your-key.pem ubuntu@<elastic-ip>`) and prepare it:

```bash
sudo apt update && sudo apt -y upgrade
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && newgrp docker
docker compose version        # must be 2.24 or newer

# Log rotation, so container logs can't fill the disk
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "5" } }
EOF
sudo systemctl restart docker

# 2 GB swap as a safety net on a 4 GB machine
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

sudo apt -y install unattended-upgrades
sudo mkdir -p /opt/swiftdrop && sudo chown ubuntu:ubuntu /opt/swiftdrop
```

## 2. Server: the `.env` (once)

The server needs only this one file. GitHub copies everything else on each deploy. Get the template onto the
server (copy-paste it, or `scp deploy/env.production.example ubuntu@<ip>:/opt/swiftdrop/.env`), then:

```bash
cd /opt/swiftdrop
chmod 600 .env
nano .env                     # every CHANGE_ME, your domain, Gmail app password, GHCR_OWNER
```

Generate the secrets on the server, a different one for each variable:

```bash
openssl rand -base64 48       # JWT_SECRET, API_KEY_PEPPER, WEBHOOK_SECRET_KEY
openssl rand -hex 32          # POSTGRES_PASSWORD, RABBITMQ_PASSWORD, REDIS_PASSWORD
```

Keep a copy of `.env` in a password manager. Later changes to `API_KEY_PEPPER` or `WEBHOOK_SECRET_KEY`
break every merchant API key or webhook secret. `POSTGRES_PASSWORD` is only used the first time the database
starts.

Also:

- **Google sign-in**: add `https://<your-domain>` to the OAuth client's Authorized JavaScript origins, or leave
  `GOOGLE_CLIENT_ID` empty to hide the button.
- **Gmail**: turn on 2-Step Verification, then create an app password for `MAIL_PASSWORD`.

## 3. GitHub: deploy key and secrets (once)

On **your computer**, create a key that only GitHub uses:

```bash
ssh-keygen -t ed25519 -N "" -C github-deploy -f swiftdrop_deploy
ssh-copy-id -i swiftdrop_deploy.pub -o IdentityFile=your-key.pem ubuntu@<elastic-ip>
#   (or append swiftdrop_deploy.pub to /home/ubuntu/.ssh/authorized_keys on the server)
ssh-keyscan -t ed25519 <elastic-ip>        # copy the output for EC2_KNOWN_HOSTS (use the same address as EC2_HOST)
```

In the repository: **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | Value |
|--------|-------|
| `EC2_HOST` | The Elastic IP (or the domain) |
| `EC2_USER` | `ubuntu` |
| `EC2_SSH_KEY` | The whole content of `swiftdrop_deploy` (the private key, including the BEGIN/END lines) |
| `EC2_KNOWN_HOSTS` | The `ssh-keyscan` output line |

Then delete the local `swiftdrop_deploy` files, or keep them in a password manager. If the key ever leaks,
remove its line from `authorized_keys`.

The server logs in to GHCR with each run's own short-lived token, so no registry password is stored anywhere.
Until `EC2_HOST` is set, the deploy job is skipped with a notice, and CI stays green.

## 4. Deploy

Push to `main` (or merge a pull request). Then: **Actions > CI**, where `Deploy / Deploy to EC2` runs after
`Publish images to GHCR`. The first run takes a few minutes longer: images are pulled and Caddy requests the
certificate.

What a deploy does on the server (`deploy/remote-deploy.sh`):

1. Sets `IMAGE_TAG=sha-<commit>` (and `COMPOSE_FILE`, `GHCR_OWNER`) in `.env`.
2. Runs `preflight.sh`. **Any error stops the deploy** before anything changes.
3. Backs up the database to `/opt/swiftdrop/backups/` (the 5 newest are kept).
4. Pulls the images, recreates what changed, waits until every container is healthy, then checks
   `https://<domain>/api/v1/health`.
5. If that fails, it goes back to the previous tag and the run turns red. **Database migrations are not
   undone**: if the old version can't work with the new schema, restore the backup from step 3.

Deploys never overlap, and a newer push never cancels one halfway.

**Roll back by hand:** Actions > Deploy > Run workflow, with `image_tag` set to the previous good tag, e.g.
`sha-1a2b3c4` (the tags are in the CI run logs and on the repository's Packages page).

## 5. Check after the first deploy

| Check | Expected |
|-------|----------|
| `curl -I http://<domain>` | Redirect to `https://` |
| `curl https://<domain>/api/v1/health` | 200 |
| `https://<domain>/swagger-ui.html` | Not the API docs (dev profile is off) |
| From your laptop: `nc -zv <ip> 5432`, `6379`, `5672`, `8080`, `15672` | All refused or timed out |
| Admin sign-in at `/admin/login`, then refresh | Still signed in |
| Customer sign-up | Verification email arrives; its link starts with `https://<domain>` |
| Book a parcel | Real data, no sample parcels |
| Public tracking open while the admin changes the status | Updates live |
| Courier delivers with a photo, then `docker compose up -d --force-recreate backend` | Photo still opens |

## 6. Day to day (on the server, in `/opt/swiftdrop`)

`.env` sets `COMPOSE_FILE`, so a plain `docker compose` always includes the production override.

| Task | Command |
|------|---------|
| Status / logs | `docker compose ps`, `docker compose logs -f --tail=200 backend` |
| Restart one service | `docker compose restart backend` |
| Apply a `.env` change | `docker compose up -d` |
| Change the admin password | Edit `ADMIN_PASSWORD` in `.env`, then `docker compose up -d backend` |
| Database shell | `docker compose exec postgres psql -U swiftdrop -d swiftdrop` |
| Backup now | `docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \| gzip > backups/manual-$(date +%F).sql.gz` |
| RabbitMQ UI | `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' swiftdrop-rabbitmq-1`, then from your laptop `ssh -L 15672:<that-ip>:15672 ubuntu@<ip>` and open http://localhost:15672 |
| Disk usage | `df -h && docker system df` |

Nightly off-server backups (S3) and monitoring: [HostingPlan.md](../HostingPlan.md), sections 6 and 7.

Never run `docker compose down -v` on the server: `-v` deletes the database, the proof photos and the
certificates.

## Without GitHub Actions

Clone the repository on the server instead, then build there: in `.env` set
`COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml`, run `sh deploy/preflight.sh`, then
`docker compose up -d --build` (10 to 15 minutes the first time; needs the swap). Update with `git pull`
and the same command.
