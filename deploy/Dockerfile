FROM node:22-trixie-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg postgresql-client-17 fonts-dejavu-core \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/ server/
COPY db/migrations/ db/migrations/
COPY public/ public/
COPY fixtures/ fixtures/
COPY scripts/ scripts/
# The host extracts releases with umask 077. Only code needs to be readable here.
RUN chmod -R a+rX server db public fixtures scripts package.json package-lock.json \
    && mkdir -p data backups && chown node:node data backups
USER node
ENV NODE_ENV=production
CMD ["node","server/index.mjs"]
