# Asterisk PBX (Podman / Alpine / Quadlet)

Alpine Linux 公式パッケージの Asterisk 22 (LTS) を、**x86_64 / aarch64 共通の Containerfile** で動かします
(OpenBlocks IX9、Raspberry Pi 想定)。起動は **Quadlet + `systemctl --user`** (rootless)。

含まれるもの: asterisk, asterisk-fax (spandsp), asterisk-srtp, 英語音声, 日本語音声 (ja / ulaw), MOH,
mpg123 (MP3Player 用), tiff-tools (FAX の PDF 変換用), tini, nodejs (ダッシュボード用)
(非 root `asterisk` ユーザで実行)

## ファイル
| パス | 役割 |
|---|---|
| `Containerfile` | イメージ定義 |
| `entrypoint.sh` | 起動のたびに `modules.conf` (pjsip モジュール数の上限対策) と `manager.conf` (ダッシュボード用 AMI) を生成し、ダッシュボードを起動。サンプル設定は投入しない |
| `dashboard/` | 登録状況・通話状況のダッシュボード (TypeScript / React / shadcn/ui)。`Containerfile` の多段ビルドでイメージに同梱 |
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

## ダッシュボード (登録状況・通話状況)
コンテナ内で Asterisk と一緒に起動し、**`http://localhost:8181/`** (127.0.0.1 のみ) で表示します。
WebSocket で状態を push するため、画面は自動更新されます。

| 表示 | 内容 |
|---|---|
| サマリ | 登録数 (Registered / 全体)、通話数・チャネル数、エンドポイント数、稼働時間・バージョン |
| 登録状況 | アウトバウンド登録 (`type=registration`) の状態と次回更新までの時間 |
| 通話状況 | 通話ごとのチャネル、発信/相手番号、アプリケーション、経過時間 |
| エンドポイント | デバイス状態、通話数、端末が登録した連絡先 (遅延・User-Agent) |

- **待受は `127.0.0.1` のみ**です。別マシンから見る場合は SSH ポートフォワードを使います:
  `ssh -L 8181:localhost:8181 <ホスト>` → ブラウザで `http://localhost:8181/`
- ポートは `DASHBOARD_PORT` で変更します (既定 8181)。`network=host` のため、ホスト側で空いているポートを指定してください。
  `make install DASHBOARD_PORT=8282`
- 状態は Asterisk の **AMI** から取得します (専用の ARI/HTTP は使いません)。`entrypoint.sh` が `manager.conf` を
  起動のたびに生成します。`127.0.0.1:5038` のみ・ランダムなパスワード・参照系の権限 (`system,call,reporting`)
  だけで、`command` / `originate` は許可しません。`conf/` に `manager.conf` を置く必要はありません。
- ダッシュボードが異常終了しても Asterisk は止まらず、5 秒後に自動再起動します (`make logs` に `dashboard:` で出力)。
- ブラウザには AMI の生データを渡さず、表示項目だけを転送します (AMI の応答にはパスワードが含まれるため)。
  Host / Origin を検証し、`localhost` 以外の Host や他サイトからの WebSocket 接続は拒否します。
- 通話履歴 (終了した通話) は保持しません。現在の状態のみ表示します。

### ダッシュボードの開発
`dashboard/` で `pnpm` を使います (Node.js 24 以降)。

```bash
cd dashboard
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 型チェック / Biome / テスト
pnpm build                                 # dist/ にサーバとブラウザ用をビルド
```

画面は `pnpm dev` (Vite) で確認できます。`/ws` はコンテナ内ではなく `127.0.0.1:8181` へ中継されるため、
稼働中のダッシュボードが必要です。

## 注意
- Asterisk は `TZ` を無視して UTC で時刻を出力します (ログや `core show settings` の時刻が JST と 9 時間ずれます)。
  ダッシュボードは Asterisk の時刻表記に依存しない方式で稼働時間を求めています。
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
