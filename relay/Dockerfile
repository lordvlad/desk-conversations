# deskconv-relay (Bun target). Build context: the relay/ directory.
#   docker build -t deskconv-relay relay/
#   docker run -p 8787:8787 -e ALLOWED_ORIGINS=https://your.app.example deskconv-relay
# Dependencies are installed from relay/package.json alone (the monorepo lockfile is not needed).
FROM oven/bun:1-alpine

WORKDIR /app
COPY package.json ./
RUN bun install --production --no-save

COPY src ./src

ENV NODE_ENV=production \
    PORT=8787
EXPOSE 8787

USER bun

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["bun", "src/bun.ts"]
