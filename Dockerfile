# Senjuku Nihongo — Production Dockerfile for CyberPanel Docker Manager & Self-Hosted Docker
# Pure Node.js v24 Alpine (zero external npm dependencies, native node:sqlite)
FROM node:24-alpine

LABEL org.opencontainers.image.title="Senjuku Nihongo"
LABEL org.opencontainers.image.description="Interactive Japanese reading, vocabulary, speaking & Kana-writing web app (Minna no Nihongo I, Lessons 1-25)"

WORKDIR /app

# Copy application source (secrets, local DBs, and TTS cache are excluded via .dockerignore)
COPY . .

# Create persistent runtime data directory (mount a host volume to /data in CyberPanel)
RUN mkdir -p /data/tts-cache

# Default container environment (override any of these in CyberPanel Docker Manager -> Env)
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/data/senjuku.db \
    TTS_CACHE_DIR=/data/tts-cache \
    SKIP_SMTP=1

# Persist SQLite database and Neural TTS audio cache outside /app/data (which holds static lesson JS files)
VOLUME ["/data"]

# CyberPanel Docker Manager reads EXPOSE to pre-fill the container port mapping
EXPOSE 3000

# Zero-dependency healthcheck using Node.js v24 built-in fetch
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
