#!/bin/sh
# conf/*.conf を data/etc へ配置する (Quadlet の ExecStartPre から起動毎に実行)
#   usage: deploy-conf.sh <conf ディレクトリ> <data/etc ディレクトリ>
# data/etc は rootless podman の subuid 所有のため podman unshare 経由で操作する。
# 100:101 はコンテナ内の asterisk ユーザ/グループ。
set -eu

SRC=${1:?usage: $0 <conf-dir> <etc-dir>}
DST=${2:?usage: $0 <conf-dir> <etc-dir>}

mkdir -p "$DST"
podman unshare sh -c '
    set -eu
    cp -f "$1"/*.conf "$2"/
    chown 100:101 "$2"/*.conf
    chmod 640 "$2"/*.conf
' _ "$SRC" "$DST"
