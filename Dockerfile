# All three stages pin the node:24-alpine multi-arch index digest; Dependabot's docker ecosystem keeps it current.

# The build stage only compiles TypeScript to platform-independent JavaScript,
# so it runs natively on the builder. Under QEMU, a full `npm ci` (dev deps
# included) intermittently died with "qemu: uncaught target signal 4 (Illegal
# instruction)" and hung the arm64 build until the job was cancelled.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Production dependencies on the target platform: better-sqlite3 is a native
# module. It uses its musl prebuild when one exists and compiles otherwise.
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# A Docker named volume at /data inherits this owner, so uid 1000 can write it.
RUN mkdir /data && chown 1000:1000 /data
# Numeric, not `USER node`: a Kubernetes runAsNonRoot check can't resolve a
# user name to a uid. 1000:1000 is node:24-alpine's `node` user.
USER 1000:1000
EXPOSE 3000
CMD ["node", "dist/index.js"]
