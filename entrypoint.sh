#!/bin/sh
# 起動のたびに必要な設定を生成する。
# サンプル設定 (asterisk-sample-config) は投入しない。pjsip.conf 等はユーザが
# /etc/asterisk (data/etc) に配置したものをそのまま使う。
set -eu

CONF=/etc/asterisk

# Alpine の pjproject は pjsip モジュール数の上限が 32 のため、全部読み込むと
# "Too many modules registered!" で res_pjsip_refer が登録に失敗する。
# 不要な pjsip モジュールを noload して上限内に収める (毎回上書き)。
cat > "$CONF/modules.conf" <<'EOF'
; entrypoint.sh が起動のたびに生成する (手編集しても上書きされる)
[modules]
autoload=yes
noload = res_pjsip_aoc.so
noload = res_pjsip_history.so
noload = res_pjsip_phoneprov_provider.so
noload = res_pjsip_publish_asterisk.so
noload = res_pjsip_one_touch_record_info.so
noload = res_pjsip_send_to_voicemail.so
noload = res_pjsip_empty_info.so
noload = res_pjsip_messaging.so
EOF

# ダッシュボード用の AMI (Asterisk Manager Interface) を localhost 限定で有効化する。
# 認証情報は起動のたびにランダム生成し、manager.conf (600) とダッシュボードの環境変数にだけ渡す。
# 権限は参照系 (system/call/reporting) と、発信 (originate)・通話の操作 (call: Redirect / Setvar。Hangup / PJSIPHangup は system) のみ。command / config は与えない。
start_dashboard() {
    secret=$(tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 32)
    (
        umask 077
        cat > "$CONF/manager.conf" <<EOF2
; entrypoint.sh が起動のたびに生成する (手編集しても上書きされる)
[general]
enabled = yes
port = 5038
bindaddr = 127.0.0.1
displayconnects = no

[dashboard]
secret = $secret
deny = 0.0.0.0/0.0.0.0
permit = 127.0.0.1/255.255.255.255
read = system,call,reporting
write = system,call,reporting,originate
EOF2
    )
    # ダッシュボードが異常終了しても Asterisk は止めず、5 秒後に再起動する
    (
        export AMI_SECRET="$secret" AMI_USER=dashboard
        while :; do
            node /opt/dashboard/dist/server/main.js || true
            echo "entrypoint: dashboard exited, restarting in 5s" >&2
            sleep 5
        done
    ) &
}

# Asterisk を常駐起動するときだけダッシュボードを起動する (asterisk -V などでは起動しない)
case "$*" in
    "asterisk -f"*) start_dashboard ;;
esac

exec "$@"
