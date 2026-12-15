# Running the game on a server

How to put Cthulhu VTT on a server of your own so that players reach it at an address such as
`https://vtt.example.com`: with Docker Compose or as a plain service, behind nginx with HTTPS,
with backups. The commands are for a Linux server (Debian or Ubuntu); adjust them for others.

What the game needs:

- **Node.js 22.13 or newer** (24 LTS is what it is tested with) and **PostgreSQL 11 or newer**,
  or Docker with Compose, which brings both.
- **A persistent disk** for the database and the uploaded images (`UPLOADS_DIR`). Images are
  files, not database rows: back up both, together.
- **One open port for players**: 443 (and 80 for the certificate) through nginx. Port 3000,
  where the game listens, stays closed to the outside.
- **WebSockets** through every proxy in between: the game's moves, rolls and scenes travel over
  socket.io. nginx needs the `Upgrade` headers below; without them pages connect but stay behind.

## Settings

Both ways read the same settings from `.env` in the project folder (see README.md for each one):

```env
DB_NAME=cthulhu_vtt
DB_USER=postgres
DB_PASSWORD=<a long random password>
JWT_SECRET=<random string, at least 32 characters>
TRUST_PROXY=1
```

Generate the secret and the password with
`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
(or `openssl rand -base64 48`). Keep `.env` readable only by the account that runs the game:
`chmod 600 .env`. Whoever knows `JWT_SECRET` can sign in as anyone.

`TRUST_PROXY=1` says there is one proxy (nginx) in front of the game, so that wrong passwords
and room keys are counted per player, not for everyone at once. Set it to `0` (or leave it out)
only when players connect to the game's port directly.

## Option A: Docker Compose

`docker-compose.yml` runs the game and PostgreSQL 18, with two volumes: `db-data` (the database)
and `uploads` (the images). The game listens on `127.0.0.1:3000`, for nginx on the same machine.

```bash
git clone <the repository's address> /opt/cthulhu-vtt
cd /opt/cthulhu-vtt
nano .env                      # the settings above
docker compose up -d --build
docker compose logs -f app     # "Server running on port 3000" once it is ready
```

The game applies new database migrations by itself each time it starts. Compose restarts both
containers after a crash or a reboot (`restart: unless-stopped`), as long as Docker itself starts
at boot (`systemctl enable docker`).

Updating:

```bash
cd /opt/cthulhu-vtt
scripts/backup.sh            # see Backups; with Compose: COMPOSE=1 scripts/backup.sh
git pull
docker compose up -d --build
```

**A game on a local network, without nginx:** change the app's `ports` line to `"3000:3000"`
and set `TRUST_PROXY=0` in `.env`. Players open `http://<the server's address>:3000`. Without
HTTPS everything, passwords included, crosses the network in the clear: keep it to a network
you trust.

## Option B: a plain service (systemd)

```bash
# Node.js 24 LTS from NodeSource, and PostgreSQL
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash -
sudo apt install -y nodejs postgresql
sudo -u postgres psql -c "ALTER USER postgres PASSWORD '<the DB_PASSWORD from .env>';"

# An account of its own, the code and the images' folder
sudo useradd --system --home /opt/cthulhu-vtt --shell /usr/sbin/nologin cthulhu
sudo git clone <the repository's address> /opt/cthulhu-vtt
sudo mkdir -p /var/lib/cthulhu-vtt/uploads
sudo chown -R cthulhu: /opt/cthulhu-vtt /var/lib/cthulhu-vtt
cd /opt/cthulhu-vtt
sudo -u cthulhu npm ci --omit=dev
sudo -u cthulhu nano .env      # the settings above, plus UPLOADS_DIR=/var/lib/cthulhu-vtt/uploads
sudo chmod 600 .env
sudo -u cthulhu npm run db:setup
```

`/etc/systemd/system/cthulhu-vtt.service`:

```ini
[Unit]
Description=Cthulhu VTT
After=network.target postgresql.service
Wants=postgresql.service

[Service]
User=cthulhu
WorkingDirectory=/opt/cthulhu-vtt
Environment=NODE_ENV=production
# New migrations first, then the game; .env in WorkingDirectory holds the settings
ExecStartPre=/usr/bin/node server/db/setup.js
ExecStart=/usr/bin/node server/index.js
Restart=on-failure
RestartSec=5
# The game stops cleanly on SIGTERM, players connected or not
TimeoutStopSec=20
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cthulhu-vtt
journalctl -u cthulhu-vtt -f     # the game's log
```

Updating: `scripts/backup.sh`, then `sudo -u cthulhu git pull`, `sudo -u cthulhu npm ci --omit=dev`
and `sudo systemctl restart cthulhu-vtt` (the restart applies new migrations).

## HTTPS with nginx

Point the domain's DNS record at the server, then:

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
```

`/etc/nginx/sites-available/cthulhu-vtt`:

```nginx
# WebSockets: "Connection: upgrade" only when the page asks for one
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name vtt.example.com;

    # Images up to 10 MB (the game's own limit), with room for the request around them
    client_max_body_size 11m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # A game session keeps its WebSocket open for hours
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }

    # World and room archives come with their pictures: up to 100 MB (see Archives below)
    location = /api/worlds/import {
        client_max_body_size 101m;
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 5m;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/cthulhu-vtt /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d vtt.example.com      # adds HTTPS and the redirect from http, renews itself
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

Open `https://vtt.example.com`: the game page loads, and in the room the dice and the scenes
answer at once (if pages connect but stay behind, the WebSocket headers are missing). The game
sends its own security headers (Content-Security-Policy and others): nginx need not add any.

## Backups

`scripts/backup.sh` writes a folder per run, `<target>/<date-time>/`, with `database.dump`
(`pg_dump`, custom format) and `uploads.tar.gz`, and keeps the newest 14 (`KEEP=30` for more).

```bash
cd /opt/cthulhu-vtt
scripts/backup.sh /var/backups/cthulhu-vtt               # plain service: reads .env
COMPOSE=1 scripts/backup.sh /var/backups/cthulhu-vtt     # Docker Compose
```

Every night at 04:15, from the crontab of the account that can read `.env` (`crontab -e`):

```cron
15 4 * * * cd /opt/cthulhu-vtt && scripts/backup.sh /var/backups/cthulhu-vtt >> /var/log/cthulhu-vtt-backup.log 2>&1
```

Copy the backups off the server too (another machine, cloud storage): a backup on the same disk
goes with it. And try a restore once, on another machine, before you need one.

### Restoring

Stop the game first, so that nobody changes the room while it is restored.

Plain service:

```bash
sudo systemctl stop cthulhu-vtt
cd /var/backups/cthulhu-vtt/<date-time>
PGPASSWORD=<DB_PASSWORD> pg_restore -h localhost -U postgres -d cthulhu_vtt --clean --if-exists database.dump
sudo rm -rf /var/lib/cthulhu-vtt/uploads
sudo tar -C /var/lib/cthulhu-vtt -xzf uploads.tar.gz && sudo chown -R cthulhu: /var/lib/cthulhu-vtt/uploads
sudo systemctl start cthulhu-vtt
```

Docker Compose (from the project folder):

```bash
docker compose stop app
docker compose exec -T db pg_restore -U postgres -d cthulhu_vtt --clean --if-exists < /var/backups/cthulhu-vtt/<date-time>/database.dump
docker compose run --rm --no-deps -T app sh -c 'rm -rf /data/uploads/* && tar -C /data -xzf -' < /var/backups/cthulhu-vtt/<date-time>/uploads.tar.gz
docker compose start app
```

## Forgotten passwords

The administrator makes a one-time link for a player who forgot their password:

```bash
npm run user:reset-link -- <name or email>                        # systemd
docker compose exec app npm run user:reset-link -- <name or email>  # Docker Compose
```

Give the link to the player in private: whoever opens it can choose the account's password. It
works once, for `PASSWORD_RESET_TTL_MINUTES` (60 by default), and a new link replaces the old one.
The link starts with `PUBLIC_URL`, so set it to the address players open (for example
`https://cthulhu.example.com`).

To let players do it themselves, set a mail server too: `SMTP_HOST`, `SMTP_PORT` (587 by default),
`SMTP_SECURE` (`true` for port 465), `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM`. With these and
`PUBLIC_URL` the sign-in form offers "Forgot your password?", which mails the link to the
account's address. The answer is the same whether or not the account exists. One client address
may ask for 5 letters an hour, and one account gets at most 3 an hour.

## Archives

The Keeper can export a world or a room with its pictures to one file and import it on another
server (see [room-configuration.md](room-configuration.md#archives)). An import may be up to 100 MB:
behind nginx, the `location = /api/worlds/import` block (above) allows it; without that block,
large imports fail with 413.

## Before inviting players

- `JWT_SECRET` and `DB_PASSWORD` are long, random and only in `.env` (mode 600).
- Only ports 22, 80 and 443 are open; 3000 and 5432 are not reachable from outside.
- `TRUST_PROXY=1` behind nginx.
- A backup ran, and one restore was tried.
