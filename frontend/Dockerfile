# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG ARCHIVE_API_ORIGIN=http://backend:8000
ARG NEXT_PUBLIC_FEEDBACK_URL=""
ARG NEXT_PUBLIC_BUILD_VERSION=""
RUN test -n "$ARCHIVE_API_ORIGIN"
ENV ARCHIVE_API_ORIGIN=$ARCHIVE_API_ORIGIN \
    NEXT_PUBLIC_FEEDBACK_URL=$NEXT_PUBLIC_FEEDBACK_URL \
    NEXT_PUBLIC_BUILD_VERSION=$NEXT_PUBLIC_BUILD_VERSION

RUN npx next build --webpack

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3017 \
    HOSTNAME=0.0.0.0

ARG ARCHIVE_API_ORIGIN=http://backend:8000
ENV ARCHIVE_API_ORIGIN=$ARCHIVE_API_ORIGIN

COPY --from=build --chown=node:node /app ./

USER node

EXPOSE 3017

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3017/', { redirect: 'manual' }).then((r) => process.exit(r.status >= 200 && r.status < 400 ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["npm", "run", "start", "--", "-H", "0.0.0.0", "-p", "3017"]
