# SwiftDrop on the AWS Free Tier: one EC2, GitHub Actions, no domain

This guide runs the whole stack (Caddy, React/nginx, Spring Boot, PostgreSQL, RabbitMQ, Redis) on **one free-tier
EC2 instance**. GitHub Actions builds and deploys every push to `main`. A free **DuckDNS** name stands in for a
domain. It builds on [README.md](README.md) (the general deploy guide) and [../HostingPlan.md](../HostingPlan.md)
(background, security review). Where they differ, this guide is the free-tier version.

**Current plan: a 7-day demo on m7i-flex.large (8 GB), paid from the remaining USD 75 in credits** (about $18.50;
section 1.1). Steps marked *t3.small only* are for running it for months on 2 GB instead; skip them.

```
git push main ─▶ GitHub Actions: tests ─▶ images to ghcr.io ─▶ SSH deploy to EC2
                                                                   │
Browser ─https─▶ swiftdrop-xyz.duckdns.org ─▶ Elastic IP ─▶ EC2 m7i-flex.large (8 GB)
                                                             caddy :80/:443 (Let's Encrypt)
                                                               └▶ frontend (nginx) ─/api─▶ backend (Spring Boot)
                                                                                           ├ postgres
                                                                                           ├ rabbitmq
                                                                                           └ redis
```

---

## 0. Readiness verdict

**Ready.** The deploy pipeline, security hardening and rollback logic were already production-grade. The setup was
sized for a 4 GB t3.medium, which is **not** free-tier eligible; on the 8 GB m7i-flex.large those defaults fit as
they are. For a 2 GB t3.small, the memory limits can now be lowered from `.env`.

| Area | Status |
|------|--------|
| Production compose override (only 80/443 published, `prod` profile, no mock data, no Mailpit) | Ready |
| HTTPS via Caddy + Let's Encrypt, Secure session cookie | Ready (needs a host name: DuckDNS, section 3) |
| CI (tests, image build, publish to GHCR) and SSH deploy with health check + automatic rollback | Ready |
| `.env` preflight (placeholders, weak secrets, DNS, CRLF) | Ready |
| Secrets not in git (`.env`, `*.pem` ignored; only `.env.example` tracked) | Ready |
| Line endings (`.gitattributes` forces LF, so the `.sh` files work when pushed from Windows) | Ready |
| **Memory**: the prod limits add up to about 3.3 GB (backend alone 1.5 GB) | Fits 8 GB as is. For 2 GB: limits now come from `.env` ("Small instance" block) |
| Repository pushed to GitHub | **Your step**: the local repo has no `origin/main`, so it looks like it was never pushed and CI has never run |
| AWS instance, DuckDNS name, GitHub secrets, Gmail app password | **Your steps** (below) |

What changed in the repo (defaults are unchanged, so a 4 GB server behaves exactly as before):

- `docker-compose.prod.yml`: `mem_limit` of every service, PostgreSQL `shared_buffers`/`max_connections`,
  Redis `maxmemory` and RabbitMQ Erlang flags are read from `.env`, with the old values as defaults.
- `deploy/env.production.example`: new **"Small instance (2 GB)"** block, and a DuckDNS hint for `PUBLIC_HOST`.
- `deploy/preflight.sh`: warns when the server has under 3.5 GB of RAM and the small block isn't set, or has no swap.

---

## 1. Which free tier you have, and which instance to pick

AWS has two free tiers, depending on when the account was created:

| Account created | What you get | Usable for SwiftDrop? |
|-----------------|--------------|-----------------------|
| **On or after 15 July 2025** (Free plan) | USD 100 sign-up credit + up to 100 more for completing activities. Lasts **6 months or until the credits run out**. Eligible types: t3.micro, t3.small, t4g.micro, t4g.small, c7i-flex.large, m7i-flex.large | **Yes** |
| Before 15 July 2025 | 750 h/month of t2.micro/t3.micro for 12 months from sign-up | No. A 1 GB micro can't hold this stack, and these accounts are now past their 12 months anyway |

Check yours: **Billing and Cost Management > Free Tier** (it shows the plan, remaining credits and end date).

### 1.1 The 7-day plan: m7i-flex.large

Hourly prices in Mumbai (ap-south-1, on-demand, approximate). Each instance is x86, so the existing amd64 CI images
run on all of them. A week is 168 hours; every row adds about $0.85 for the public IPv4 ($0.005/h) and $0.40 for the
20 GB gp3 disk.

| Type | RAM | Per hour | 7 days, all in | Verdict |
|------|-----|----------|----------------|---------|
| t3.micro | 1 GB | $0.0112 | ~$3 | Too small: Java + PostgreSQL + RabbitMQ won't fit |
| t3.small | 2 GB | $0.0224 | ~$5 | Works, but tight: small-instance limits, swap, CPU credits |
| c7i-flex.large | 4 GB | $0.085 | ~$15.50 | Fine; the 4 GB defaults just fit (keep the swap) |
| **m7i-flex.large** | **8 GB** | **$0.101** | **~$18.50** | **Chosen: the 4 GB defaults with room to spare, no CPU credits to watch** |

With USD 75 left, the week leaves about $56. If you forget to tear it down, it keeps costing about **$2.60 a day**
(so the credits would last about 4 weeks). The free plan also ends 6 months after the account was created,
whichever comes first: check the date in Billing > Free Tier.

Differences from the t3.small steps further down:

- 3.1: instance type **m7i-flex.large**; there is no "Credit specification" setting (it isn't a t3).
- 4: the swap file is optional (harmless to keep).
- 5: leave the **"Small instance"** block in `.env` commented out.
- Day 7: section 12 (tear down, so nothing keeps charging).

### 1.2 Running it for months instead: t3.small (2 GB)

**Budget with t3.small** (ap-south-1, approximate): instance ~$16.4 + public IPv4/Elastic IP ~$3.6 + 20 GB gp3
~$2 = **about $22/month**. It needs the small-instance memory limits below and a 2 GB swap file. (t4g.small is
about half the price but ARM: CI would need multi-arch builds first.)

> **When the free period ends**, a Free-plan account must be upgraded to the Paid plan to keep running; otherwise
> AWS closes it. Check the dates in Billing > Free Tier and decide a few weeks before.

### 1.3 Memory plan for 2 GB (*t3.small only*)

| Container | Limit (`.env`) | Typical use |
|-----------|---------------|-------------|
| backend (JVM heap = 50% of the limit, Serial GC) | 900m | 450 to 650 MB |
| rabbitmq | 320m | 130 to 180 MB |
| postgres (`shared_buffers=64MB`) | 320m | 60 to 150 MB |
| redis (`maxmemory 48mb`) | 96m | ~10 MB |
| caddy | 96m | 20 to 40 MB |
| frontend (nginx) | 64m | ~10 MB |
| Ubuntu + Docker | n/a | ~300 MB |

Limits are ceilings, not reservations. Typical total is about 1.2 to 1.4 GB, and the 2 GB swap absorbs peaks.
Check real numbers after the deploy with `docker stats --no-stream`.

---

## 2. AWS account safety (5 minutes, do it first)

1. Sign in as the root user once and turn on **MFA** (IAM > Security credentials).
2. Create an **IAM user** with console access for daily work (AdministratorAccess is fine for one person), with MFA.
3. **Billing > Budgets > Create budget**: a monthly **cost budget of $25** with email alerts at 80% and 100%.
   The week should cost about $18.50, so an alert means something is running that shouldn't be. (Credits are
   applied to the bill, so set the budget on costs *before* credits if the console offers that filter.)
4. Switch the console region (top right) to **Asia Pacific (Mumbai) ap-south-1**, the closest to Sri Lanka.

---

## 3. Launch the server

### 3.1 EC2 instance

EC2 > **Launch instance**:

| Setting | Value |
|---------|-------|
| Name | `swiftdrop` |
| AMI | **Ubuntu Server 24.04 LTS, 64-bit (x86)**, the one marked "Free tier eligible" |
| Instance type | **m7i-flex.large** (or t3.small for the long-running 2 GB setup) |
| Key pair | Create new: ED25519, `.pem`, name `swiftdrop-admin`. Save it, you can't download it again |
| Network | Default VPC, **Auto-assign public IP: Enable** |
| Security group | Create new `swiftdrop-sg` with the 3 rules in 3.2 |
| Storage | **20 GiB gp3** (enough for images, data and backups; the plan bills per GB) |
| Advanced > **Credit specification** | *t3.small only*: **Standard** (t3 defaults to "Unlimited", which charges extra when CPU stays high). Not shown for m7i-flex |
| Advanced > Metadata version | **V2 only (token required)** |
| Advanced > Metadata response hop limit | **1** (containers can't reach the instance credentials) |

*t3.small only*: if the very first deploy is slow because the CPU is throttled, you can switch the credit
specification to Unlimited for an hour (Actions > Instance settings > Change credit specification) and back.

### 3.2 Security group (inbound)

| Type | Port | Source | Why |
|------|------|--------|-----|
| SSH | 22 | 0.0.0.0/0 | GitHub Actions runners use changing IPs. Logins are key-only on Ubuntu EC2 images |
| HTTP | 80 | 0.0.0.0/0 and ::/0 | Let's Encrypt challenge + redirect to HTTPS |
| HTTPS | 443 | 0.0.0.0/0 and ::/0 | The app |

Never open 5432, 5672, 15672, 6379, 8025 or 8080. The prod override doesn't publish them anyway.

### 3.3 Elastic IP

EC2 > Elastic IPs > **Allocate** > Actions > **Associate** with the `swiftdrop` instance. The address now survives
stop/start, so the DuckDNS record and the GitHub secrets never need to change. (A public IPv4 costs the same with or
without an Elastic IP while it's attached. An Elastic IP that is **not** attached is still billed, so release it if
you delete the instance.)

### 3.4 Free host name with DuckDNS (instead of a domain)

HTTPS needs a host name: Let's Encrypt won't issue for `*.amazonaws.com` names, and the session cookie is `Secure`,
so plain `http://<ip>` signs users out on every refresh.

1. Go to <https://www.duckdns.org> and sign in with GitHub or Google.
2. Add a subdomain, for example `swiftdrop-asanka`, giving **`swiftdrop-asanka.duckdns.org`**.
3. Put the **Elastic IP** in "current ip" and click **update ip**. The IP is static, so no updater script is needed.
4. Check from your PC: `nslookup swiftdrop-asanka.duckdns.org` must return the Elastic IP.

DuckDNS is on the Public Suffix List, so your name gets its own Let's Encrypt rate limits rather than sharing them
with every other DuckDNS user. Fallback: `<ip-with-dashes>.sslip.io` (e.g. `13-233-10-20.sslip.io`) needs no
sign-up, but if Let's Encrypt answers "too many certificates", switch to DuckDNS.

Later, with a real domain: point an A record at the same Elastic IP, change `PUBLIC_HOST`, `FRONTEND_URL` and
`FRONTEND_BASE_URL` in `.env`, then run a deploy. Caddy gets the new certificate by itself.

---

## 4. Prepare the server (once)

From **PowerShell** on your PC. Windows' built-in OpenSSH refuses keys that other users can read, so fix the
permissions first:

```powershell
cd $HOME\Downloads                      # wherever swiftdrop-admin.pem is
icacls swiftdrop-admin.pem /inheritance:r /grant:r "$($env:USERNAME):(R)"
ssh -i swiftdrop-admin.pem ubuntu@<ELASTIC_IP>
```

On the server:

```bash
sudo apt update && sudo apt -y upgrade
sudo timedatectl set-timezone Asia/Colombo

# Docker Engine + Compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit                                    # log out and back in so the docker group applies
```

```bash
ssh -i swiftdrop-admin.pem ubuntu@<ELASTIC_IP>
docker compose version                  # must be 2.24 or newer

# Container log rotation, so logs can't fill the 20 GB disk
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
EOF
sudo systemctl restart docker

# 2 GB swap: required on t3.small (2 GB), an optional safety net on m7i-flex.large (8 GB)
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf && sudo sysctl --system >/dev/null
free -h                                 # Swap: 2.0Gi

# Automatic security updates
sudo apt -y install unattended-upgrades

# App folder (GitHub Actions copies the compose files here on every deploy)
sudo mkdir -p /opt/swiftdrop && sudo chown ubuntu:ubuntu /opt/swiftdrop
```

---

## 5. The server's `.env` (once)

From PowerShell, in your project folder, copy the template up:

```powershell
cd C:\Users\Asanka\Desktop\SwiftDropHost
scp -i $HOME\Downloads\swiftdrop-admin.pem deploy\env.production.example ubuntu@<ELASTIC_IP>:/opt/swiftdrop/.env
```

On the server:

```bash
cd /opt/swiftdrop
chmod 600 .env
sed -i 's/\r$//' .env                   # in case Windows added CRLF line endings

# Generate secrets: run each line once per variable, every value different
openssl rand -base64 48 | tr -d '\n/+=' ; echo   # JWT_SECRET, API_KEY_PEPPER, WEBHOOK_SECRET_KEY
openssl rand -hex 32                             # POSTGRES_PASSWORD, RABBITMQ_PASSWORD, REDIS_PASSWORD
nano .env
```

In `nano`, set:

| Key | Value |
|-----|-------|
| `GHCR_OWNER` | `asankaxtremes` (your GitHub user, **lowercase**) |
| `PUBLIC_HOST` | `swiftdrop-asanka.duckdns.org` |
| `FRONTEND_URL`, `FRONTEND_BASE_URL` | `https://swiftdrop-asanka.duckdns.org` |
| Every `CHANGE_ME` | Generated secrets; `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` (16+ chars, no `$`) |
| `MAIL_USERNAME`, `MAIL_FROM` | Your Gmail address (the same in both) |
| `MAIL_PASSWORD` | Gmail app password, 16 letters **without spaces** (section 6) |
| **Small instance block** | m7i-flex.large: **leave it commented out**. *t3.small only*: remove the `# ` in front of **every** line from `BACKEND_MEM_LIMIT` to `CADDY_MEM_LIMIT` |

Save (Ctrl+O, Enter, Ctrl+X). Then check it with the same script every deploy runs. From PowerShell:

```powershell
ssh -i $HOME\Downloads\swiftdrop-admin.pem ubuntu@<ELASTIC_IP> "mkdir -p /opt/swiftdrop/deploy"
scp -i $HOME\Downloads\swiftdrop-admin.pem deploy\preflight.sh ubuntu@<ELASTIC_IP>:/opt/swiftdrop/deploy/
```

On the server:

```bash
cd /opt/swiftdrop && sh deploy/preflight.sh
```

It must end with `OK`. Fix every `ERROR` line (it never prints secret values). `IMAGE_TAG` and `COMPOSE_FILE`
can stay as they are: every deploy sets them itself.

Copy the finished `.env` into a password manager. Changing `API_KEY_PEPPER` or `WEBHOOK_SECRET_KEY` later breaks
every merchant API key or webhook secret.

---

## 6. Gmail and Google sign-in

- **Gmail app password**: Google Account > Security > turn on **2-Step Verification**, then search "App passwords",
  create one named `SwiftDrop`, paste the 16 letters without spaces into `MAIL_PASSWORD`. Gmail allows about 500
  mails a day, plenty for a demo.
- **Google sign-in** (optional): Google Cloud Console > APIs & Services > Credentials > your OAuth "Web application"
  client > **Authorized JavaScript origins** > add `https://swiftdrop-asanka.duckdns.org`. Put the client ID in
  `GOOGLE_CLIENT_ID`. If Google refuses the origin, leave `GOOGLE_CLIENT_ID` empty: the button is hidden and email
  sign-in still works.

---

## 7. GitHub: push, deploy key, secrets (once)

### 7.1 Push the repository

The local repo has never been pushed (no `origin/main` yet). From PowerShell:

```powershell
cd C:\Users\Asanka\Desktop\SwiftDropHost
git status                              # must not list .env (it's ignored)
git add -A
git commit -m "chore: free-tier memory settings for a 2 GB EC2"
git push -u origin main
```

This first push runs CI. The deploy job is **skipped with a notice** until the secrets below exist, so it's safe
to push before the server is ready. Watch it in **Actions**: the backend, frontend, docker, helm and publish jobs
must all be green. After it, **Packages** on your GitHub profile shows `swiftdrop-backend` and `swiftdrop-frontend`.

Runner minutes: public repos are free. Private repos get 2,000 free minutes/month; each push to `main` uses roughly
20 to 30 (tests, two image builds, deploy), and pull requests a bit less.

### 7.2 A key only GitHub uses

PowerShell (Windows has no `ssh-copy-id`, so the second line does the same). `ssh-keygen` asks for a passphrase:
press **Enter twice** (none), because GitHub Actions can't type one.

```powershell
ssh-keygen -t ed25519 -C github-deploy -f swiftdrop_deploy
type swiftdrop_deploy.pub | ssh -i $HOME\Downloads\swiftdrop-admin.pem ubuntu@<ELASTIC_IP> "cat >> ~/.ssh/authorized_keys"
ssh -i swiftdrop_deploy ubuntu@<ELASTIC_IP> "echo deploy key works"
ssh-keyscan -t ed25519 <ELASTIC_IP>     # copy this whole output line for EC2_KNOWN_HOSTS
```

(If `-N '""'` asks for a passphrase anyway, just press Enter twice.)

### 7.3 Repository secrets

GitHub > repository > **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | Value |
|--------|-------|
| `EC2_HOST` | The Elastic IP (the same address you passed to `ssh-keyscan`) |
| `EC2_USER` | `ubuntu` |
| `EC2_SSH_KEY` | Full content of the file `swiftdrop_deploy` (private key, with the BEGIN/END lines): `Get-Content swiftdrop_deploy -Raw \| Set-Clipboard` |
| `EC2_KNOWN_HOSTS` | The `ssh-keyscan` line |

The workflow uses a GitHub **environment** named `production`; GitHub creates it on the first deploy. Optional:
Settings > Environments > production > **Required reviewers** if you want to approve each deploy.

Then delete `swiftdrop_deploy` and `swiftdrop_deploy.pub` from your PC (or keep them in a password manager).

---

## 8. First deploy

Either push any commit to `main`, or: **Actions > Deploy > Run workflow** (branch `main`, empty tag), which deploys
the images from the last CI run.

The deploy job (`.github/workflows/deploy.yml` + `deploy/remote-deploy.sh`):

1. Copies the compose files, `deploy/caddy` and the scripts to `/opt/swiftdrop`.
2. Logs the server in to GHCR with the run's short-lived token (no password is stored on the server).
3. Pins `IMAGE_TAG=sha-<commit>` in `.env` and runs `preflight.sh`. **Any error stops here**, nothing changes.
4. Backs up the database (from the second deploy on; keeps the 5 newest in `/opt/swiftdrop/backups`).
5. Pulls, starts everything, waits until every container is healthy and `https://<host>/api/v1/health` answers.
6. On failure: prints the backend log and rolls back to the previous tag.

The first deploy takes 5 to 10 minutes on a t3.small (image pulls, Flyway migrations, JVM warm-up, certificate).

---

## 9. Check it

From your PC:

| Check | Expected |
|-------|----------|
| Open `https://swiftdrop-asanka.duckdns.org` | App loads, padlock is valid |
| `curl -I http://swiftdrop-asanka.duckdns.org` | `308` redirect to `https://` |
| `curl https://swiftdrop-asanka.duckdns.org/api/v1/health` | `200` |
| `/swagger-ui.html` | Not the API docs (dev profile is off) |
| `Test-NetConnection <ELASTIC_IP> -Port 5432` (and 6379, 5672, 15672, 8080) | `TcpTestSucceeded : False` |
| Admin sign-in at `/admin/login`, then refresh the page | Still signed in |
| Customer sign-up | Verification email arrives; its link starts with `https://swiftdrop-asanka.duckdns.org` |
| Courier delivers with a photo, then on the server `docker compose up -d --force-recreate backend` | The photo still opens |

On the server (`cd /opt/swiftdrop`):

```bash
docker compose ps                       # every service "healthy"
docker stats --no-stream                # memory per container, compare with section 1
free -h                                 # a little swap in use is fine; most of it in use is not
```

---

## 10. Day to day

| Task | How |
|------|-----|
| Release | Merge or push to `main`. CI tests, publishes and deploys by itself |
| Roll back | Actions > Deploy > Run workflow, `image_tag` = an older `sha-xxxxxxx` (see earlier CI runs). Migrations are not undone |
| Logs | `docker compose logs -f --tail=200 backend` |
| Restart a service | `docker compose restart backend` |
| Apply a `.env` change | `docker compose up -d` |
| Database shell | `docker compose exec postgres psql -U swiftdrop -d swiftdrop` |
| Disk | `df -h && docker system df` (old images are pruned after a week on each deploy) |
| Stop paying while you don't need it | Stop the instance (data stays). The Elastic IP and the volume still cost about $5/month while stopped |

Never run `docker compose down -v` on the server: `-v` deletes the database, photos and certificates.

### Backups on a free-tier budget

1. **Pre-deploy dumps** already happen on every deploy (`/opt/swiftdrop/backups`).
2. **Nightly dump** on the server, keeping the 7 newest:
   ```bash
   mkdir -p /opt/swiftdrop/backups
   cat > /opt/swiftdrop/nightly-backup.sh <<'EOF'
   #!/bin/bash
   set -euo pipefail
   cd /opt/swiftdrop
   f=backups/nightly-$(date +%F).sql.gz
   docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' | gzip > "$f"
   ls -1t backups/nightly-*.sql.gz | tail -n +8 | xargs -r rm -f
   EOF
   chmod 700 /opt/swiftdrop/nightly-backup.sh
   /opt/swiftdrop/nightly-backup.sh && ls -lh /opt/swiftdrop/backups     # must work once by hand
   (crontab -l 2>/dev/null; echo '30 2 * * * /opt/swiftdrop/nightly-backup.sh >> /opt/swiftdrop/backups/nightly.log 2>&1') | crontab -
   ```
3. **Off the server**: for a 7-day demo, copy a dump to your PC now and then (and on day 7):
   `scp -i swiftdrop-admin.pem ubuntu@<ELASTIC_IP>:/opt/swiftdrop/backups/nightly-*.sql.gz .`
   For a long run, add EC2 > Lifecycle Manager daily snapshots (keep 3). Skip them for the demo: snapshots survive
   the instance and keep charging until you delete them.

---

## 11. Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| Deploy job shows "EC2_HOST secret not set: skipping" | Add the secrets (7.3), then Actions > Deploy > Run workflow |
| `Host key verification failed` | `EC2_KNOWN_HOSTS` doesn't match `EC2_HOST`. Run `ssh-keyscan` against exactly the address in `EC2_HOST` |
| `Permission denied (publickey)` | `swiftdrop_deploy.pub` isn't in `/home/ubuntu/.ssh/authorized_keys`, or `EC2_SSH_KEY` lost its BEGIN/END lines |
| Preflight: `... does not resolve yet` / `resolves to X but this server's public IP is Y` | DuckDNS still has another IP: set the Elastic IP and click "update ip" |
| Preflight WARN about RAM | Only on a server under 3.5 GB (t3.small): the "Small instance" lines are still commented out in `.env` |
| `denied` when pulling from ghcr.io | `GHCR_OWNER` isn't your lowercase GitHub name, or CI's publish job hasn't run yet |
| A container keeps restarting, `docker inspect <name> --format '{{.State.OOMKilled}}'` is `true` | Out of memory: check `docker stats`; raise that service's limit a little (e.g. `BACKEND_MEM_LIMIT=1000m`), and confirm swap is on |
| Backend unhealthy after 5 minutes | `docker compose logs backend`: wrong DB/Redis/RabbitMQ password after editing `.env`, or a Flyway error. `POSTGRES_PASSWORD` is only applied when the database volume is first created |
| No HTTPS certificate | Port 80 closed in the security group, DNS not pointing here yet, or rate limited after many failures (wait an hour; with sslip.io, switch to DuckDNS). `docker compose logs caddy` |
| Signed out on every refresh | You are on `http://` or on the IP. Use `https://<PUBLIC_HOST>` |
| Very slow first start (t3.small) | CPU credits. Temporarily switch to Unlimited (3.1) or wait; it accrues credits while idle |
| Emails don't arrive | `MAIL_PASSWORD` must be an app password without spaces, and `MAIL_FROM` = `MAIL_USERNAME` |

---

## 12. Day 7: tear down (so nothing keeps charging)

Stopping the instance is **not** enough: the Elastic IP and the disk keep charging while it's stopped.

1. **Keep the data** (optional), from PowerShell:
   ```powershell
   ssh -i $HOME\Downloads\swiftdrop-admin.pem ubuntu@<ELASTIC_IP> "/opt/swiftdrop/nightly-backup.sh"
   scp -i $HOME\Downloads\swiftdrop-admin.pem "ubuntu@<ELASTIC_IP>:/opt/swiftdrop/backups/*.sql.gz" .
   ```
   Also keep the server's `.env` (password manager) if you may redeploy later with the same API keys.
2. **Stop the deploys**: GitHub > Settings > Secrets > delete `EC2_HOST`. Later pushes then skip the deploy job
   instead of failing.
3. **EC2 > Instances**: select `swiftdrop` > Instance state > **Terminate**.
4. **EC2 > Volumes**: no `available` volume left (the root volume is deleted with the instance by default; if one
   remains, delete it).
5. **EC2 > Elastic IPs**: select it > Actions > **Release Elastic IP address**. An Elastic IP that isn't attached
   still costs $0.005/hour.
6. **EC2 > Snapshots** and **Lifecycle Manager**: delete any you created.
7. A day later, check **Billing > Bills**: EC2 usage should have stopped. The images stay in GHCR for free.

**Redeploying later** (new instance, same steps): sections 3 to 5, update the DuckDNS IP, then the
`EC2_HOST` and `EC2_KNOWN_HOSTS` secrets (a new instance has a new host key), and run Actions > Deploy.

**Running it for months instead**: use t3.small (sections 1.2 and 1.3). When the free plan's 6 months end,
upgrade the account to the Paid plan to keep it, or AWS closes the account.
