# Multi-stage Node 22 Alpine Dockerfile for Rasayani Desk Gateway (24/7 WhatsApp bot)
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/receptionist/package.json packages/receptionist/
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/

RUN npm ci --omit=optional

COPY packages/shared packages/shared
COPY packages/receptionist packages/receptionist
COPY apps/gateway apps/gateway

RUN npm --workspace=@rasayani/shared run build \
 && npm --workspace=@rasayani/receptionist run build \
 && npm --workspace=@rasayani/gateway run build

FROM node:22-alpine AS runner
RUN apk add --no-cache ffmpeg tini \
 && addgroup -S rasayani && adduser -S rasayani -G rasayani

WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Kolkata
ENV GATEWAY_HEALTH_PORT=8080
ENV WA_AUTH_DIR=/app/auth_state

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/packages/receptionist ./packages/receptionist
COPY --from=builder /app/apps/gateway ./apps/gateway

RUN mkdir -p /app/auth_state && chown -R rasayani:rasayani /app/auth_state

USER rasayani
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/gateway/dist/index.js"]
