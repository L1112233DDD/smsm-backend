FROM oven/bun:1.1-alpine

WORKDIR /app

# Dependencies first so the layer is cached until package.json changes.
COPY package.json ./
RUN bun install

COPY . .
RUN chown -R bun:bun /app

# Headless: no interactive menu, no upstream update gate, plain log lines.
ENV SMSM_HEADLESS=true \
    LOG_FORMAT=json \
    PORT=3551 \
    MATCHMAKING_PORT=5555 \
    XMPP_PORT=5223

EXPOSE 3551 5555

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3551)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER bun
CMD ["bun", "run", "src/index.ts"]
