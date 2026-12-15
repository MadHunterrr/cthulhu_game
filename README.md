# Cthulhu VTT

A real-time Virtual Tabletop application for Call of Cthulhu and other tabletop RPGs.

## Tech Stack

**Backend:**
- Node.js (ES modules)
- Express
- socket.io
- PostgreSQL
- JWT authentication

**Frontend:**
- Plain HTML / CSS / JavaScript
- socket.io-client

## Setup

You need Node.js 22.13 or newer (24 LTS is what it is tested with), and PostgreSQL 11 or newer
with a user that has a password.

1. Install dependencies:
```bash
npm install
```

2. Create a `.env` file in the project root:
```env
PORT=3000
DB_HOST=localhost
DB_PORT=5432
DB_NAME=cthulhu_vtt
DB_USER=postgres
DB_PASSWORD=<the database user's password>
JWT_SECRET=<random string, at least 32 characters>
# Optional: how much the server logs: error, warn, info (the default) or debug, which adds
# every database query, token move and dice roll
# LOG_LEVEL=info
# Optional: where uploaded images are kept (default: ./uploads)
# UPLOADS_DIR=/var/lib/cthulhu-vtt/uploads
# Only behind a reverse proxy (nginx, a hosting platform's router): how many of them there are
# TRUST_PROXY=1
# Optional: the one other website allowed to call the API (default: any)
# CLIENT_URL=https://example.com
# Optional: the address players open the site at; password reset links start with it
# PUBLIC_URL=https://cthulhu.example.com
# Optional: how long a password reset link works, in minutes (default: 60)
# PASSWORD_RESET_TTL_MINUTES=60
# Optional: a mail server, for "Forgot your password?" on the sign-in form (needs PUBLIC_URL)
# SMTP_HOST=smtp.example.com
# SMTP_PORT=587
# SMTP_SECURE=false
# SMTP_USER=cthulhu@example.com
# SMTP_PASSWORD=<the mail account's password>
# MAIL_FROM=Cthulhu VTT <cthulhu@example.com>
```

The values shown for `PORT` and the database are the defaults. `DB_PASSWORD` has none:
the server does not start without it, so the database user needs a password.

`JWT_SECRET` signs every session and guest token: whoever knows it can sign in as anyone.
The server does not start without it, with an example value, or with one shorter than 32 characters.
Generate one with:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```
Changing it later signs everyone out, and guests can no longer take back their characters by nickname.

Wrong passwords and room keys are limited per client address: 5 wrong passwords for one account
and 20 for any accounts in 15 minutes, 20 wrong room keys in 15 minutes, 20 registrations an hour.
Behind a reverse proxy the server sees only the proxy's address, so set `TRUST_PROXY` to the number
of proxies: without it all players share one limit. Leave it unset when clients connect directly,
since then anyone could fake their address.

Images (scene pictures, room backgrounds and character portraits) are files in `UPLOADS_DIR`,
not database data: back this folder up together with the database, and keep it on a persistent disk.
On start, the server moves images that older versions stored in the database into this folder.

3. Create the database and its tables:
```bash
npm run db:setup
```
It creates the database named in `.env` if there is none (the database user then needs the right
to create databases), and applies the migrations in `server/db/migrations` that it does not have yet.
Run it again after each update: it applies only the new ones, and says so.
A database set up by hand by an older version (with `psql`) is fine too: the first run applies
every file once more, which changes nothing the database already has, and from then on keeps track.

A change to the tables goes in a new file in `server/db/migrations`, numbered after the last one.
A file already applied somewhere is never edited, and every file must be safe to run again
(`IF NOT EXISTS` and the like).

4. Start the server:
```bash
npm start
```
It writes `Server running on port 3000` once it is ready. While developing, `npm run dev`
restarts it whenever a server file changes; changes to the client need only a page reload.
Ctrl+C (or SIGTERM from a service manager) stops it, players connected or not: their pages
lose the connection and wait for the server to come back.

5. Open http://localhost:3000 in a browser. The server serves the client itself: opening
`client/index.html` as a file does not work, because the page talks to the server it was loaded from.
Players on other computers open `http://<this computer's address>:3000`.
The page loads nothing from other sites, so a game on a local network works without internet access.

To run the game on a server for players over the internet (HTTPS with nginx, Docker Compose or a
systemd service, backups), see [docs/deployment.md](docs/deployment.md).

## Rooms, guests and accounts

- **The room key** opens the room: the Keeper shares it, and players enter it with a nickname on the
  start page, without an account. A guest's character belongs to the browser it was made in, which
  keeps its proof (a token). The Keeper may take another name in the room; it stays with the room.
- **New key** (beside the key in the room) gives the room a new one: whoever came in with the old key
  is out, guests and players with accounts alike. They come back with the new key to their own
  characters, guests from the same browser and with the same nickname.
- **Another device**: when a guest wants to play from a new phone or computer, the Keeper opens the
  guest's card and presses "To another device". For an hour, whoever enters the room with that
  nickname gets the character; the browser that had it is then out.
- **Account** (under the rooms) changes the password, which signs the account out on every other
  device, signs out everywhere (this device too: a lost phone, a shared computer), or deletes the
  account with its worlds, rooms and characters.
- **A forgotten password**: the server's administrator makes a one-time link with
  `npm run user:reset-link -- <name or email>` and gives it to the player in private; the link
  opens a form for a new password, works once and for an hour, and signs the account out
  everywhere. With a mail server set up (`SMTP_HOST`, `MAIL_FROM` and `PUBLIC_URL` in `.env`),
  the sign-in form offers "Forgot your password?", which mails the link to the account's address.
- **Archives**: the Keeper exports a room (Export beside it in the list) or a whole world to one file,
  with scenes, pictures, characters and handouts, and imports it again ("Import from a file"), on this
  server or another. Imported characters are the Keeper's NPCs: nobody plays them yet.
- **Sessions** last 30 days from the last use: an open page renews its sign-in every day, so a
  long game never logs the Keeper out halfway.
- **The Keeper on two pages** (a laptop and a tablet): a change saved on one shows on the other at
  once. A save from a page that missed a change is refused, and that page loads the room again
  and says so, instead of undoing the other page's change.

## Dice and character cards

- **Dice buttons**: the room's dice, which the Keeper edits (d2 to d1000).
- **Several dice at once**, in the field under the buttons: `3d6×5`, `2d6+6`, `1d3+1d4`, `1d100-10`
  (`к` for `d` and `x` for `×` work too). A sum multiplied as a whole needs brackets: `(2d6+6)×5`.
- **Checks from the card**: the name of a characteristic, a skill, Sanity or Luck rolls d100 against
  its value, after a dialog for the value (half of it for a hard task, say) and up to two bonus or
  penalty dice. Everyone sees the level: critical success (01), extreme (a fifth of the value or
  less), hard (half or less), success, failure, fumble (100, or 96 and up when the value is under
  50). Sanity and Luck only succeed or fail. A Sanity check may carry its loss, such as `0/1d4`:
  the result says how much was lost (the most on a fumble).
- **After a roll**, buttons under it: **Push** a failed skill or characteristic check (once, not a
  fumble), **Luck** to bring a check to a success, hard or extreme success for a point of Luck per
  point over (taken from the card), and **Apply** a Sanity loss or a damage roll to a card (damage
  less armour if chosen). Applying marks what follows: a major wound, unconscious, dying or dead;
  temporary insanity (after 5 or more Sanity at once, if an Intelligence check succeeds), indefinite
  (a fifth of the day's Sanity) or permanent (0). The conditions show and can be changed on the card.
- **Skill ticks**: a successful skill check ticks the skill's box on the card. **Development**
  (on the card) rolls every ticked skill and raises those that improve, and can roll Luck to recover.
- **Opposed checks** (the Keeper's, beside the dice): two sides, characters or anyone with a value,
  rolled together; the higher level wins, then the higher value.
- **Damage**: 🎲 beside a weapon's damage rolls it, with the character's damage bonus for `DB`.
- **Hidden rolls**: the Keeper's "Hidden" box under the dice: only the Keeper's pages see the roll.
- **Derived attributes** (hit points, magic points, Sanity, movement, build, damage bonus, and Dodge
  and the own language) follow the characteristics, age and Cthulhu Mythos, until changed by hand.
- **Both languages**: cards are made from a Ukrainian template, and the words it knows (skills,
  the starting weapon, armour, status) read in English when the interface is in English. The card
  keeps its own words.
- **A card as a file**: export saves it as JSON, import fills a card from one, print gives a sheet
  for paper. The Keeper copies a character (as an NPC) or moves one to another room of the world;
  a moved player's character takes its player along.

## At the table

- **Handouts** (the room's third tab): letters, clippings, photographs. The Keeper writes them, adds
  a picture, and shows each to everyone, to some characters' players, or to nobody yet. A player sees
  only those shown to them, and a new one opens by itself.
- **Chat** (sidebar): messages to the room, or whispered to one participant, which only the two of
  them read. The Keeper can clear it.
- **Party** (sidebar, the Keeper's): every character's hit points, Sanity, magic points, Luck and
  conditions at a glance. **New day** makes Sanity lost from then on count afresh towards
  indefinite insanity.
- **Fight** (sidebar): the order by DEX, highest first (a readied firearm counts 50 more), with
  the round and whose turn it is. The Keeper starts it with the characters chosen, adds anyone by
  name and DEX, moves the turn and ends it; players follow it.
- **Fog of war**: the Keeper covers a scene picture and reveals parts of it with the mouse; players
  see only the revealed parts. It hides the picture on screen only: a player who knows how can still
  open the picture file, so a secret map belongs in a hidden scene, not under fog.
- **Keyboard and screen readers**: every control has a name, the tabs follow the arrow keys, rolls
  and chat messages are read out as they come, and animations stop when the system asks for less
  motion.

## Tests

```bash
npm test                      # every suite, a line for each
npm test -- unit              # a group: unit, server or browser
npm test -- scenes images     # suites by name
node tests/browser/scenes.test.js   # one suite, with every check it makes
npm run lint                  # ESLint's recommended rules, for the server, the page and the tests
```
- `tests/unit`: functions of the client and server on their own.
- `tests/server`: the API and sockets of a real server, and `npm run db:setup`.
- `tests/browser`: the page in a real browser, as players use it.

On GitHub, `.github/workflows/test.yml` runs `npm run lint` and `npm test` on every push to `main`
and every pull request, with PostgreSQL 18 and the runner's Chrome.

The suites start their own server on port 3100 (`TEST_PORT`), on the database `cthulhu_vtt_test`
(`TEST_DB_NAME`) on the PostgreSQL server that `.env` names. They drop that database and make it
again, so its name must contain "test" and differ from `DB_NAME`: they refuse to run otherwise.
The browser suites use Chrome or Edge already on the computer; set `BROWSER_PATH` when it is
elsewhere. Without one they are skipped. A run takes about six minutes, most of it the browser
suites waiting for messages to fade, as players see them.

## Architecture

- **Server is authoritative** - all game state lives on the server
- **Clients are not trusted** - all data is validated server-side
- **WebSocket for real-time sync** - socket.io handles live updates
- **REST API for persistence** - authentication and room management

## Development

- Use `npm run dev` for auto-reload during development
- Check the code with `npm run lint` (ESLint's recommended rules)
- `LOG_LEVEL=debug` in `.env` makes the server log every database query, token move and dice roll;
  the page logs its own messages to the browser console after `localStorage.setItem('debug', '1')`
  and a reload
- Keep functions small and single-responsibility
- Add TODO comments for incomplete features

## Project Structure

```
/server          # Backend application
  /socket        # WebSocket handlers
  /routes        # REST API routes
  /services      # Business logic
  /db            # Database connection, migrations, npm run db:setup
  /middleware    # Express middleware
  /utils         # Utilities

/client          # Frontend application
  /css           # Styles, one file per part of the page
  /locales       # Interface text in English and Ukrainian (see docs/i18n.md)

/tests           # npm test (see Tests)
  /helpers       # A server on the test database, a browser, checks

/docs            # Room configuration, translations, deployment
/scripts         # backup.sh (see docs/deployment.md), password-reset-link.js (npm run user:reset-link)
Dockerfile, docker-compose.yml   # the game and PostgreSQL in containers
```
