FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY . .
RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app
ARG INSTALL_VERIFICATION_TOOLS=true

RUN apk add --no-cache git docker-cli openssh-client ca-certificates \
  && if [ "$INSTALL_VERIFICATION_TOOLS" = "true" ]; then \
       apk add --no-cache \
         chromium \
         nss \
         freetype \
         harfbuzz \
         font-freefont \
         font-wqy-zenhei \
         android-tools \
       && fc-cache -f; \
     fi

RUN corepack enable && corepack prepare pnpm@latest --activate
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/src ./src
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/tsconfig.json ./

ENV NODE_ENV=production
ENV PORT=4318
ENV FORGEFLOW_AUTH_MODE=team
ENV FORGEFLOW_MAX_CONCURRENCY=2
ENV FORGEFLOW_CHROME_PATH=/usr/bin/chromium-browser

VOLUME ["/app/data"]
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4318/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "start"]
