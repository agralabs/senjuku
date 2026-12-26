# Senjuku Nihongo — Production Dockerfile (Node.js v24 Alpine + MariaDB mysql2)
FROM node:24-alpine

LABEL org.opencontainers.image.title="Senjuku Nihongo"
LABEL org.opencontainers.image.description="Interactive Japanese reading, vocabulary, speaking & Kana-writing web app (Minna no Nihongo I, Lessons 1-25)"

WORKDIR /app

# Install production dependency (mysql2)
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# Copy application source (secrets, local DBs, and TTS cache are excluded via .dockerignore)
COPY . .

# Create persistent runtime directory for Neural TTS audio cache
RUN mkdir -p /data/tts-cache

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_HOST=mariadb \
    DB_PORT=3306 \
    DB_USER=senjuku \
    DB_NAME=senjuku \
    TTS_CACHE_DIR=/data/tts-cache \
    SKIP_SMTP=1

VOLUME ["/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
