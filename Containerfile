# syntax=docker/dockerfile:1
# Asterisk PBX (Alpine Linux) - linux/amd64 / linux/arm64 共通
# Alpine の公式パッケージを使うため、アーキテクチャ別の分岐は不要
ARG ALPINE_VERSION=3.25

# --- ダッシュボードのビルド (成果物の dist と本番依存だけを最終イメージへ渡す) ---
FROM docker.io/library/alpine:${ALPINE_VERSION} AS dashboard-build
RUN apk add --no-cache nodejs pnpm
WORKDIR /build
COPY dashboard/package.json dashboard/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY dashboard/ ./
RUN pnpm run build \
    && rm -rf node_modules \
    && pnpm install --frozen-lockfile --prod

# --- 実行イメージ ---
FROM docker.io/library/alpine:${ALPINE_VERSION}

LABEL org.opencontainers.image.title="asterisk" \
      org.opencontainers.image.description="Asterisk PBX on Alpine Linux (multi-arch)"

# TZ はコンテナ起動時に -e TZ=Asia/Tokyo で指定
RUN apk add --no-cache \
        asterisk \
        asterisk-fax \
        asterisk-sounds-en \
        asterisk-sounds-moh \
        asterisk-srtp \
        ghostscript \
        mpg123 \
        tiff-tools \
        tzdata \
        tini \
        nodejs \
    && install -d -o asterisk -g asterisk /var/run/asterisk /var/log/asterisk /var/spool/asterisk /var/lib/asterisk

# 日本語コア音声 (language=ja 用 / ulaw 版)。SHA1 で改ざん・破損を検出する
ARG SOUNDS_JA_VERSION=1.6.1
ARG SOUNDS_JA_SHA1=ce00afea0e7e7310a7bc5096f23162efcd437a48
RUN f=asterisk-core-sounds-ja-ulaw-${SOUNDS_JA_VERSION}.tar.gz \
    && wget -q -O "/tmp/$f" "https://downloads.asterisk.org/pub/telephony/sounds/releases/$f" \
    && echo "${SOUNDS_JA_SHA1}  /tmp/$f" | sha1sum -c - \
    && mkdir -p /usr/share/asterisk/sounds/ja \
    && tar -xzf "/tmp/$f" -C /usr/share/asterisk/sounds/ja \
    && rm -f "/tmp/$f"

COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh

# ダッシュボード (TypeScript → JS にビルド済み / 実行時は node のみ)
COPY --from=dashboard-build /build/dist /opt/dashboard/dist
COPY --from=dashboard-build /build/node_modules /opt/dashboard/node_modules
COPY --from=dashboard-build /build/package.json /opt/dashboard/package.json

# 非 root で実行 (パッケージが作成する asterisk ユーザ)
USER asterisk

VOLUME ["/etc/asterisk", "/var/lib/asterisk", "/var/spool/asterisk", "/var/log/asterisk"]

# SIP(UDP/TCP) 5060, SIP-TLS 5061, RTP 10000-20000/udp
# NAT 越えと RTP の広いポート範囲のため、通常は --network host で起動する
# ダッシュボード (HTTP/WebSocket) は既定で 127.0.0.1:${DASHBOARD_PORT:-8181} のみで待ち受ける (EXPOSE 対象外)
# 他のアドレスで待ち受けるときは DASHBOARD_BIND / DASHBOARD_ALLOWED_HOSTS を指定する
ENV DASHBOARD_PORT=8181 \
    DASHBOARD_BIND=127.0.0.1
EXPOSE 5060/udp 5060/tcp 5061/tcp 10000-20000/udp

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD asterisk -rx "core show uptime" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["asterisk", "-f", "-v"]
