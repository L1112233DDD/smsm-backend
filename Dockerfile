FROM oven/bun:1.3-alpine

WORKDIR /app

# Dependencies first so the layer is cached until package.json changes.
COPY package.json ./
RUN bun install

COPY . .
RUN chown -R bun:bun /app

# XMPP listens on 5223 inside the container; a STARTTLS proxy (tools/xmpp-tls-proxy.mjs)
# publishes 5222 in front of it for Season 1 clients.
ENV PORT=3551 \
    XMPP_PORT=5223

EXPOSE 3551 5555

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3551)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER bun
CMD ["bun", "run", "src/index.ts"]
