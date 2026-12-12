FROM node:24.13.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS web-build
ENV NEXT_TELEMETRY_DISABLED=1 CLINIC_API_URL=http://coordinator:4100
COPY . .
RUN npm run build

FROM node:24.13.0-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build --chown=node:node /app/.next/standalone ./
COPY --from=web-build --chown=node:node /app/.next/static ./.next/static
COPY --from=web-build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]

FROM docker:29.1.3-cli AS docker-cli
FROM node:24.13.0-bookworm-slim AS coordinator
WORKDIR /app
ENV NODE_ENV=production CLINIC_LISTEN=0.0.0.0 CLINIC_DATA_DIR=/clinic-data PORT=4100
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY lib ./lib
COPY server ./server
COPY samples ./samples
EXPOSE 4100
CMD ["node", "server/index.mjs"]
