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

1. Install dependencies:
```bash
npm install
```

2. Create a `.env` file in the root directory:
```env
PORT=3000
DATABASE_URL=postgresql://user:password@localhost:5432/cthulhu_vtt
JWT_SECRET=<random string, at least 32 characters>
# Optional: where uploaded images are kept (default: ./uploads)
UPLOADS_DIR=/var/lib/cthulhu-vtt/uploads
# Only behind a reverse proxy (nginx, a hosting platform's router): how many of them there are
# TRUST_PROXY=1
```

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

3. Set up the database:
```bash
psql -U your_user -d cthulhu_vtt -f server/db/schema.sql
```

4. Start the server:
```bash
npm start
```

5. Open `client/index.html` in your browser or serve the client folder with a static server.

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
