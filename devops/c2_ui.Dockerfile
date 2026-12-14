# c2_ui runtime: server deps only. dist/ and server/ are bind-mounted from app/c2_ui (c2-compose.yaml).
# Build from the repo root:
#   docker buildx build --builder default -f devops/c2_ui.Dockerfile -t ghcr.io/piuslim373/c2_ui_image:0.1.0 --load .
#   docker push ghcr.io/piuslim373/c2_ui_image:0.1.0
FROM node:22-slim
LABEL org.opencontainers.image.source=https://github.com/PiusLim373/htxgrrt_c2

ENV NODE_ENV=production
WORKDIR /app
COPY src/c2_ui/package.json src/c2_ui/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

EXPOSE 3010
CMD ["node", "server/c2_backend.js"]
