# c2_mock runtime: python deps only. The c2_mock package is bind-mounted at /app (devops/spawn_mocks.sh).
# Build:
#   docker buildx build --builder default -f devops/c2_mock.Dockerfile -t ghcr.io/piuslim373/c2_mock_image:0.1.0 --load src/c2_mock
#   docker push ghcr.io/piuslim373/c2_mock_image:0.1.0
FROM python:3.12-slim
LABEL org.opencontainers.image.source=https://github.com/PiusLim373/htxgrrt_c2

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

CMD ["python", "-m", "c2_mock.main"]
