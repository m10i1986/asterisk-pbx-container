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

exec "$@"
