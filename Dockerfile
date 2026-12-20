FROM node:22-alpine

WORKDIR /app

# better-sqlite3 needs build tools to compile its native binding on alpine
RUN apk add --no-cache python3 make g++ su-exec

COPY package*.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

RUN mkdir -p /data
VOLUME ["/data"]

ENV DATA_DIR=/data
ENV PORT=8080
ENV PUID=99 PGID=100

EXPOSE 8080

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh \
 && printf '#!/bin/sh\nexec node /app/server/cli.js "$@"\n' > /usr/local/bin/mc-mod-hub \
 && chmod 755 /usr/local/bin/mc-mod-hub

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "server/index.js"]
