# c2_fleet runtime: python deps only. The c2_fleet package is bind-mounted from app/c2_fleet.
# Build:
#   docker buildx build --builder default -f devops/c2_fleet.Dockerfile -t ghcr.io/piuslim373/c2_fleet_image:0.1.0 --load src/c2_fleet
#   docker push ghcr.io/piuslim373/c2_fleet_image:0.1.0
FROM python:3.12-slim
LABEL org.opencontainers.image.source=https://github.com/PiusLim373/htxgrrt_c2

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

CMD ["uvicorn", "c2_fleet.main:app", "--host", "127.0.0.1", "--port", "3002"]
