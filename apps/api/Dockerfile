# =============================================================================
# API Dockerfile - Multi-stage build
# =============================================================================

# -----------------------------------------------------------------------------
# Base stage — Debian slim (DuckDB requires full glibc; Alpine/musl segfaults)
# -----------------------------------------------------------------------------
FROM node:24-slim AS base
WORKDIR /app
# Install OpenSSL for Prisma and build tools for native modules
RUN apt-get update && \
    apt-get install -y --no-install-recommends openssl python3 make g++ && \
    rm -rf /var/lib/apt/lists/*
RUN corepack enable

# -----------------------------------------------------------------------------
# Dependencies stage
# -----------------------------------------------------------------------------
FROM base AS deps
COPY package*.json ./
# Using npm install since this is a workspace package without its own lock file.
# Installed before prisma/ and scripts/ are copied, so a schema or script change
# keeps this layer cached (the install is the slow part of the build).
# The PDF library brings a native canvas to draw pages (35 MB): Knecta only reads text.
RUN npm install --ignore-scripts && \
    rm -rf node_modules/@napi-rs/canvas* && \
    npm rebuild duckdb
COPY prisma ./prisma/
COPY scripts ./scripts/
# Set dummy DATABASE_URL for Prisma generate (actual connection not needed at build time)
RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

# -----------------------------------------------------------------------------
# Development stage
# -----------------------------------------------------------------------------
# Every later stage starts from deps, so node_modules exists in one layer only.
# Copying it into each stage took ~20 s per copy and tripled the cache export.
FROM deps AS development
COPY . .
EXPOSE 3000
CMD ["npm", "run", "start:dev"]

# -----------------------------------------------------------------------------
# Build stage
# -----------------------------------------------------------------------------
FROM deps AS build
COPY . .
# The build copies the benchmark pack files (.sql, .yaml) into dist
# (nest-cli.json assets); the check fails the image if any is missing.
RUN npm run build && node scripts/verify-benchmark-packs.js

# -----------------------------------------------------------------------------
# Production stage
# -----------------------------------------------------------------------------
# deps already holds node_modules, package*.json, prisma/ and scripts/.
FROM deps AS production
COPY --from=build /app/dist ./dist
# The browser file of the API reference (/api/docs), read from here at start
COPY vendor ./vendor
# Build-time source commit (the git commit is the version). Declared last so a
# new commit never invalidates the cached npm install layers above.
ARG GIT_SHA=""
ARG GIT_REF=""
ARG BUILD_TIME=""
ENV KNECTA_GIT_SHA=$GIT_SHA \
    KNECTA_GIT_REF=$GIT_REF \
    KNECTA_BUILD_TIME=$BUILD_TIME
LABEL org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.ref.name=$GIT_REF \
      org.opencontainers.image.created=$BUILD_TIME \
      org.opencontainers.image.source="https://github.com/marinoscar/Knecta"
EXPOSE 3000
CMD ["npm", "run", "start:prod"]
