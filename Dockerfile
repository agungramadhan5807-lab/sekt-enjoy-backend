FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends lua5.1 git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN git clone --depth 1 https://github.com/prometheus-lua/Prometheus.git /app/Prometheus
COPY server.js /app/server.js
ENV NODE_ENV=production
ENV PROMETHEUS_DIR=/app/Prometheus
ENV LUA_BIN=lua5.1
EXPOSE 3000
CMD ["node", "server.js"]
