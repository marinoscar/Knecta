# =============================================================================
# Web Dockerfile - Multi-stage build
# =============================================================================

# -----------------------------------------------------------------------------
# Base stage
# -----------------------------------------------------------------------------
FROM node:20-alpine AS base
WORKDIR /app

# -----------------------------------------------------------------------------
# Dependencies stage
# -----------------------------------------------------------------------------
FROM base AS deps
COPY package*.json ./
# Using npm install since this is a workspace package without its own lock file
RUN npm install

# -----------------------------------------------------------------------------
# Development stage
# -----------------------------------------------------------------------------
FROM base AS development
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host"]

# -----------------------------------------------------------------------------
# Build stage
# -----------------------------------------------------------------------------
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time source commit, baked into the bundle by Vite (import.meta.env.VITE_*).
# Declared after the dependency layers so a new commit keeps the npm cache.
ARG GIT_SHA=""
ARG GIT_REF=""
ARG BUILD_TIME=""
ENV VITE_GIT_SHA=$GIT_SHA \
    VITE_GIT_REF=$GIT_REF \
    VITE_BUILD_TIME=$BUILD_TIME
RUN npm run build

# -----------------------------------------------------------------------------
# Production stage (nginx to serve static files)
# -----------------------------------------------------------------------------
FROM nginx:alpine AS production
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
ARG GIT_SHA=""
ARG GIT_REF=""
ARG BUILD_TIME=""
LABEL org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.ref.name=$GIT_REF \
      org.opencontainers.image.created=$BUILD_TIME \
      org.opencontainers.image.source="https://github.com/marinoscar/Knecta"
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
