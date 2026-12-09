# Asterisk PBX (Podman / Alpine / Quadlet)

Alpine Linux 公式パッケージの Asterisk 22 (LTS) を、**x86_64 / aarch64 共通の Containerfile** で動かします
(OpenBlocks IX9、Raspberry Pi 想定)。起動は **Quadlet + `systemctl --user`** (rootless)。

含まれるもの: asterisk, asterisk-fax (spandsp), asterisk-srtp, 英語音声, 日本語音声 (ja / ulaw), MOH,
mpg123 (MP3Player 用), tiff-tools (FAX の PDF 変換用), tini
(非 root `asterisk` ユーザで実行)

## ファイル
| パス | 役割 |
|---|---|
| `Containerfile` | イメージ定義 |
| `entrypoint.sh` | 起動のたびに `modules.conf` を生成 (pjsip モジュール数の上限対策)。サンプル設定は投入しない |
| `conf/` | **設定の正本**。`*.conf` を起動のたびに `data/etc` へ配置 (下記「設定の変更」) |
| `deploy-conf.sh` | `conf/*.conf` を `data/etc` へコピーし、所有者・権限を設定 (Quadlet の `ExecStartPre` から実行) |
| `asterisk.container.in` | Quadlet テンプレート (`make install` で配置) |
| `Makefile` | build / save / load / install など (`make help` で一覧) |
| `workspace/` | ダイヤルプランが使う作業ディレクトリ。`mp3/` (読み取り専用) と `tmp/` (FAX 一時ファイル) |
| `.podman/` | **podman のイメージストレージ** (OS 側を圧迫しない) |
| `images/` | `make save` で出力するイメージ tar (アーキ別) |
| `data/` | 設定・DB・ログの永続化先 (`etc lib spool log`) |

`.podman/` `images/` `data/` は Git 管理外です。

## 使い方
```bash
make build      # 実行環境のアーキテクチャ用にビルド
make install    # Quadlet 配置 → systemctl --user start asterisk
loginctl enable-linger $USER   # ログアウト後・再起動後も自動起動
make cli        # Asterisk CLI (詳細度 -rvv)
make logs       # journalctl --user -u asterisk -f
```

`make cli` は詳細度 2 (`-rvv`) で接続します。着信ごとのダイヤルプラン実行など、詳細度 3 の情報を見たいときは
CLI 内で `core set verbose 3` を実行してください。

### 別アーキテクチャへの配布 (ビルド機 → IX9 / Raspberry Pi)
Arm 機と x86 機でそれぞれ `make build` するのが確実 (QEMU 不要)。
低スペック機でビルドしたくない場合:
```bash
make save                      # images/asterisk-<arch>.tar を生成
# tar を対象機の images/ へコピー後、対象機で:
make load && make install
```
`PLATFORM=linux/amd64 make build` は qemu-user-static がある場合のみ可能です。

## 設定の変更
設定ファイルは `conf/` を編集します。**`data/etc` を直接編集しても、次回起動時に `conf/` の内容で上書きされます。**

```bash
vi conf/extensions.conf
make restart    # 起動時に conf/*.conf が data/etc へ配置される
```

- 配置は `ExecStartPre` で起動時にだけ行われます。`core reload` だけでは `conf/` の変更は反映されません。
- `conf/` に無い `data/etc/*.conf` は、起動時に削除されます (`modules.conf` と `*.conf` 以外は対象外)。
  `conf/` から消したアカウントのファイルが `#include` で読み込まれ続けることはありません。
  削除したファイル名は `make logs` (`deploy-conf: remove stale ...`) で確認できます。
  `data/etc` にだけ手動で置いた `*.conf` も削除されるため、残したい設定は `conf/` に置いてください。
- `modules.conf` は `entrypoint.sh` が起動のたびに生成します。`conf/` には置きません。

### アカウント情報 (Git 管理外)
認証情報を含むため、次のファイルは `.gitignore` 対象です。マシンごとに `conf/` へ作成してください。

| ファイル | 内容 | 読み込み元 |
|---|---|---|
| `conf/pjsip_account_*.conf` | アカウントごとの PJSIP 設定 (auth / endpoint など) | `pjsip.conf` の `#include` |
| `conf/extensions_account_*.conf` | アカウントごとのダイヤルプラン (コンテキスト) | `extensions.conf` の `#include` |

`#include` のワイルドカードに一致するファイルが **1 つも無いと、`pjsip.conf` / `extensions.conf` 全体が読み込めません**。
最低 1 つずつ (空のコメントだけのファイルでも可) 配置してください。
`pjsip_account_*.conf` はパスワードを含むため、権限は `600` を推奨します (デプロイ時に `640` へ変更されます)。

## 注意
- `data/` 配下は Quadlet の `:U` により subuid 所有になります。参照・削除は `podman unshare` を使います。
  例: `podman unshare cat data/etc/pjsip.conf` → `podman exec asterisk asterisk -rx 'pjsip show transports'`
- ダイヤルプランは `/opt/asterisk/workspace/{mp3,tmp}` を参照します。Quadlet がホストの `workspace/{mp3,tmp}` を
  同じパスでマウントします。
- 起動ログに `Unable to load config file 'cdr.conf'` などの ERROR が多数出ます。サンプル設定を投入しないため、
  未配置の設定ファイルが組み込みの既定値で動作しているだけで、動作には影響しません。
  気になる場合は、該当ファイルを `conf/` に追加してください。
- `acl.conf` の `acl_default` は全アドレスを許可しています (`anonymous` エンドポイントが参照)。
  インターネットへ公開する場合は `permit` を必要な範囲に絞ってください。
- `network=host` のため、FW で 5060/udp,tcp と RTP 10000-20000/udp を必要範囲だけ許可してください。
- ストレージ設定は `CONTAINERS_STORAGE_CONF=$PWD/.podman/storage.conf`。手動で `podman` を使う場合は export してください。
