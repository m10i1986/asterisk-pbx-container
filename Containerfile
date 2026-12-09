# syntax=docker/dockerfile:1
# Asterisk PBX (Alpine Linux) - linux/amd64 / linux/arm64 共通
# Alpine の公式パッケージを使うため、アーキテクチャ別の分岐は不要
ARG ALPINE_VERSION=3.25
FROM docker.io/library/alpine:${ALPINE_VERSION}

LABEL org.opencontainers.image.title="asterisk" \
      org.opencontainers.image.description="Asterisk PBX on Alpine Linux (multi-arch)"

# TZ はコンテナ起動時に -e TZ=Asia/Tokyo で指定
RUN apk add --no-cache \
        asterisk \
        asterisk-fax \
        asterisk-sample-config \
        asterisk-sounds-en \
        asterisk-sounds-moh \
        asterisk-srtp \
        tzdata \
        tini \
    # 永続化ディレクトリを bind mount しても初期設定を復元できるよう退避
    && mkdir -p /usr/share/asterisk-defaults \
    && cp -a /etc/asterisk /usr/share/asterisk-defaults/etc \
    && install -d -o asterisk -g asterisk /var/run/asterisk /var/log/asterisk /var/spool/asterisk /var/lib/asterisk

COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh

# 非 root で実行 (パッケージが作成する asterisk ユーザ)
USER asterisk

VOLUME ["/etc/asterisk", "/var/lib/asterisk", "/var/spool/asterisk", "/var/log/asterisk"]

# SIP(UDP/TCP) 5060, SIP-TLS 5061, RTP 10000-20000/udp
# NAT 越えと RTP の広いポート範囲のため、通常は --network host で起動する
EXPOSE 5060/udp 5060/tcp 5061/tcp 10000-20000/udp

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD asterisk -rx "core show uptime" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["asterisk", "-f", "-vvv"]
