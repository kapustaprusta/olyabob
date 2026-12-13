FROM docker.io/library/node:24-alpine AS build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY interactive-mockups/friends-form/fonts ../interactive-mockups/friends-form/fonts
COPY frontend ./
RUN npm run build

FROM docker.io/library/caddy:2.10.2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/frontend/dist /srv
COPY interactive-mockups/friends-form/fonts/OFL.txt /srv/fonts/OFL.txt
