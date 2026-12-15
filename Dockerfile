# The game server's image, used by docker-compose.yml (see docs/deployment.md)
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencies first: a change to the code then does not install them again
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY client ./client
# For docker compose exec app npm run user:reset-link -- <name> (see docs/deployment.md)
COPY scripts/password-reset-link.js ./scripts/

# Uploaded images live outside the image, on a volume (see docker-compose.yml)
ENV UPLOADS_DIR=/data/uploads
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# Applies the migrations the database does not have yet, then starts the server. exec: the
# server gets docker stop's SIGTERM itself and closes cleanly.
CMD ["sh", "-c", "node server/db/setup.js && exec node server/index.js"]
