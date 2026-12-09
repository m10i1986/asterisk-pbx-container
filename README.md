# Asterisk PBX (Podman / Alpine / Quadlet)

Alpine Linux 公式パッケージの Asterisk 22 (LTS) を、**x86_64 / aarch64 共通の Containerfile** で動かします
(OpenBlocks IX9、Raspberry Pi 想定)。起動は **Quadlet + `systemctl --user`** (rootless)。

含まれるもの: asterisk, asterisk-fax (spandsp), asterisk-srtp, 英語音声, MOH, tini
(非 root `asterisk` ユーザで実行)

## ファイル
| パス | 役割 |
|---|---|
| `Containerfile` / `entrypoint.sh` | イメージ定義。`/etc/asterisk` が空なら初期設定を投入 |
| `asterisk.container.in` | Quadlet テンプレート (`make install` で配置) |
| `Makefile` | build / save / load / install など |
| `.podman/` | **podman のイメージストレージ** (OS 側を圧迫しない) |
| `images/` | `make save` で出力するイメージ tar (アーキ別) |
| `data/` | 設定・DB・ログの永続化先 (`etc lib spool log`) |

## 使い方
```bash
make build      # 実行環境のアーキテクチャ用にビルド
make install    # Quadlet 配置 → systemctl --user start asterisk
loginctl enable-linger $USER   # ログアウト後・再起動後も自動起動
make cli        # Asterisk CLI
make logs       # journalctl --user -u asterisk -f
```

### 別アーキテクチャへの配布 (ビルド機 → IX9 / Raspberry Pi)
Arm 機と x86 機でそれぞれ `make build` するのが確実 (QEMU 不要)。
低スペック機でビルドしたくない場合:
```bash
make save                      # images/asterisk-<arch>.tar を生成
# tar を対象機の images/ へコピー後、対象機で:
make load && make install
```
`PLATFORM=linux/amd64 make build` は qemu-user-static がある場合のみ可能です。

## 注意
- `data/` 配下は Quadlet の `:U` により subuid 所有になります。編集は `podman unshare` を使います。
  例: `podman unshare vi data/etc/pjsip.conf` → `podman exec asterisk asterisk -rx 'core reload'`
- 初期設定はサンプルのままです。`pjsip.conf` 等を作成するまで 5060 は待ち受けません。
  ALSA / nameserver の警告はサンプル設定由来で無害です (`modules.conf` で `noload` 可)。
- `network=host` のため、FW で 5060/udp,tcp と RTP 10000-20000/udp を必要範囲だけ許可してください。
- ストレージ設定は `CONTAINERS_STORAGE_CONF=$PWD/.podman/storage.conf`。手動で `podman` を使う場合は export してください。
