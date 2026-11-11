# The build stage only compiles TypeScript to platform-independent JavaScript,
# so it runs natively on the builder. Under QEMU, a full `npm ci` (dev deps
# included) intermittently died with "qemu: uncaught target signal 4 (Illegal
# instruction)" and hung the arm64 build until the job was cancelled.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Production dependencies on the target platform: better-sqlite3 is a native
# module. It uses its musl prebuild when one exists and compiles otherwise.
FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Numeric, not `USER node`: a Kubernetes runAsNonRoot check can't resolve a
# user name to a uid. 1000:1000 is node:22-alpine's `node` user.
USER 1000:1000
EXPOSE 3000
CMD ["node", "dist/index.js"]
