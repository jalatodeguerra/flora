# Multi-stage Dockerfile for `florad` (Flora remote daemon)
# Build from the repository root:
#   docker build -f docker/Dockerfile -t flora-daemon:latest .

# ---- Stage 1: Build Colibri + standalone Flora executable ----
FROM rust:1-bookworm AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    pkg-config \
    libssl-dev \
 && rm -rf /var/lib/apt/lists/*

# Pin Colibri to the revision referenced in colibri.toml (override via --build-arg COLIBRI_REV=...)
ARG COLIBRI_REV=d60b96ec8bda18940f2191a057b42786d51a1289
RUN git clone https://github.com/jalatodeguerra/Colibri.git /opt/colibri-src \
 && cd /opt/colibri-src \
 && git checkout "${COLIBRI_REV}" \
 && cargo install --path crates/colibri-cli --locked

WORKDIR /src/flora
COPY . /src/flora

# Build the standalone `flora` binary (bundles release runner + flora-native + sqlite)
RUN colibri bindings --release \
 && colibri build --release -o /usr/local/bin/flora

# ---- Stage 2: Minimal non-root runtime image ----
FROM debian:bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system flora \
 && useradd --system --gid flora --home-dir /var/lib/flora --create-home --shell /usr/sbin/nologin flora \
 && mkdir -p /var/lib/flora \
 && chown -R flora:flora /var/lib/flora

COPY --from=builder /usr/local/bin/flora /usr/local/bin/flora

USER flora
WORKDIR /var/lib/flora

ENV FLORA_HOME=/var/lib/flora
EXPOSE 7420

VOLUME ["/var/lib/flora"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:7420/v1/health || exit 1

ENTRYPOINT ["/usr/local/bin/flora"]
CMD ["daemon", "start", "--host", "0.0.0.0", "--port", "7420", "--remote", "--home", "/var/lib/flora"]
