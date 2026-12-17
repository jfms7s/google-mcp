# All three stages pin the node:24-alpine multi-arch index digest; Dependabot's docker ecosystem keeps it current.

# The build stage only compiles TypeScript to platform-independent JavaScript,
# so it runs natively on the builder. Under QEMU, a full `npm ci` (dev deps
# included) intermittently died with "qemu: uncaught target signal 4 (Illegal
# instruction)" and hung the arm64 build until the job was cancelled.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Production dependencies on the target platform: better-sqlite3 is a native
# module. It uses its musl prebuild when one exists and compiles otherwise.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN mkdir /data && chown 1000:1000 /data
# Numeric, not `USER node`: Kubernetes runAsNonRoot can't resolve a name.
USER 1000:1000
EXPOSE 3000
CMD ["node", "dist/index.js"]
