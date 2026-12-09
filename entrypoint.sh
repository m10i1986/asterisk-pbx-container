#!/bin/sh
# 設定ディレクトリが空のときだけ初期設定を投入する (既存設定は上書きしない)
set -eu

DEFAULTS=/usr/share/asterisk-defaults/etc
CONF=/etc/asterisk

if [ -z "$(ls -A "$CONF" 2>/dev/null)" ]; then
    echo "entrypoint: $CONF is empty. Seeding default configuration."
    cp -a "$DEFAULTS"/. "$CONF"/
fi

exec "$@"
