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

You need Node.js 18 or newer and PostgreSQL 11 or newer.

1. Install dependencies:
```bash
npm install
```

2. Create the database and its tables:
```bash
createdb -U postgres cthulhu_vtt
psql -U postgres -d cthulhu_vtt -v ON_ERROR_STOP=1 -f server/db/schema.sql
psql -U postgres -d cthulhu_vtt -v ON_ERROR_STOP=1 -f server/db/migrations/002_add_room_config.sql
psql -U postgres -d cthulhu_vtt -v ON_ERROR_STOP=1 -f server/db/migrations/003_add_characters.sql
psql -U postgres -d cthulhu_vtt -v ON_ERROR_STOP=1 -f server/db/migrations/004_add_character_types.sql
psql -U postgres -d cthulhu_vtt -v ON_ERROR_STOP=1 -f server/db/migrations/005_add_worlds.sql
```
`schema.sql` makes only the first tables, and the migrations add character sheets and worlds:
all five files are needed, in this order. Run them once, on a new, empty database.
On Windows, `createdb` and `psql` are in PostgreSQL's `bin` folder, for example
`C:\Program Files\PostgreSQL\18\bin`.

To update a database made by an older version, run only the migrations it does not have yet, in order.

3. Create a `.env` file in the project root:
```env
PORT=3000
DB_HOST=localhost
DB_PORT=5432
DB_NAME=cthulhu_vtt
DB_USER=postgres
DB_PASSWORD=<the database user's password>
JWT_SECRET=<random string, at least 32 characters>
# On a server: hides the debug log, which lists every database query
# NODE_ENV=production
# Optional: where uploaded images are kept (default: ./uploads)
# UPLOADS_DIR=/var/lib/cthulhu-vtt/uploads
# Only behind a reverse proxy (nginx, a hosting platform's router): how many of them there are
# TRUST_PROXY=1
# Optional: the one other website allowed to call the API (default: any)
# CLIENT_URL=https://example.com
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

4. Start the server:
```bash
npm start
```
It writes `Server running on port 3000` once it is ready. While developing, `npm run dev`
restarts it whenever a server file changes; changes to the client need only a page reload.

5. Open http://localhost:3000 in a browser. The server serves the client itself: opening
`client/index.html` as a file does not work, because the page talks to the server it was loaded from.
Players on other computers open `http://<this computer's address>:3000`.
The page loads nothing from other sites, so a game on a local network works without internet access.

## Architecture

- **Server is authoritative** - all game state lives on the server
- **Clients are not trusted** - all data is validated server-side
- **WebSocket for real-time sync** - socket.io handles live updates
- **REST API for persistence** - authentication and room management

## Development

- Use `npm run dev` for auto-reload during development
- Follow ESLint + Prettier compatible style
- Keep functions small and single-responsibility
- Add TODO comments for incomplete features

## Project Structure

```
/server          # Backend application
  /socket        # WebSocket handlers
  /routes        # REST API routes
  /services      # Business logic
  /db            # Database setup
  /middleware    # Express middleware
  /utils         # Utilities

/client          # Frontend application
```
