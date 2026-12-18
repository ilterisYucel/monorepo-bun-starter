FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS builder

WORKDIR /app
COPY . .
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 PUPPETEER_SKIP_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN bun install --ignore-scripts

WORKDIR /app/apps/site
# Statik tek-dosya build (esbuild) — saha kimliği artık build arg değil.
RUN bun run build

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10

COPY --from=builder /app/apps/site/dist /usr/share/nginx/html

RUN echo 'server { \
  listen 80; \
  root /usr/share/nginx/html; \
  index index.html; \
  resolver 127.0.0.11 valid=10s ipv6=off; \
  gzip_static on; \
  gzip on; \
  gzip_vary on; \
  gzip_min_length 1024; \
  gzip_types text/html text/css application/json application/javascript image/svg+xml; \
  \
  location / { \
    try_files $uri $uri/ /index.html; \
  } \
  \
  location ~ ^/fields/[^/]+/ui/(.*)$ { \
    try_files /$1 /index.html; \
  } \
  \
  location /api { \
    set $backend http://field-web-service:5002; \
    proxy_pass $backend; \
    proxy_http_version 1.1; \
    proxy_set_header Upgrade $http_upgrade; \
    proxy_set_header Connection "upgrade"; \
    proxy_set_header Host $host; \
    proxy_set_header X-Real-IP $remote_addr; \
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; \
    proxy_set_header X-Forwarded-Proto $scheme; \
    proxy_read_timeout 300s; \
    proxy_connect_timeout 30s; \
    proxy_send_timeout 300s; \
  } \
  \
  location /containers/ { \
    set $backend http://field-web-service:5002; \
    proxy_pass $backend; \
    proxy_http_version 1.1; \
    proxy_set_header Upgrade $http_upgrade; \
    proxy_set_header Connection "upgrade"; \
    proxy_set_header Host $host; \
    proxy_set_header X-Real-IP $remote_addr; \
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; \
    proxy_set_header X-Forwarded-Proto $scheme; \
    proxy_read_timeout 3600s; \
    proxy_send_timeout 3600s; \
  } \
  }' > /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
