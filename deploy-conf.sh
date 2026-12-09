#!/bin/sh
# conf/*.conf を data/etc へ配置する (Quadlet の ExecStartPre から起動毎に実行)
# conf/ に無い *.conf は data/etc から削除する (削除したアカウント設定が #include で
# 読み込まれ続けるのを防ぐ)。modules.conf / manager.conf は entrypoint.sh が生成するため対象外。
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
    # コピーに成功した後でのみ削除する (conf/ が空のときに全消去しないため)
    for f in "$2"/*.conf; do
        name=${f##*/}
        case "$name" in modules.conf|manager.conf) continue ;; esac
        [ -e "$1/$name" ] && continue
        echo "deploy-conf: remove stale $name" >&2
        rm -f -- "$f"
    done
' _ "$SRC" "$DST"
