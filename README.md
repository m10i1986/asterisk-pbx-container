# Asterisk PBX (Podman / Alpine / Quadlet)

Alpine Linux 公式パッケージの Asterisk 22 (LTS) を、**x86_64 / aarch64 共通の Containerfile** で動かします
(OpenBlocks IX9、Raspberry Pi 想定)。起動は **Quadlet + `systemctl --user`** (rootless)。

含まれるもの: asterisk, asterisk-fax (spandsp), asterisk-srtp, 英語音声, 日本語音声 (ja / ulaw), MOH,
mpg123 (MP3Player 用), tiff-tools (FAX の TIFF 変換用), ghostscript (ダッシュボードの PDF → TIFF 変換用), tini, nodejs (ダッシュボード用)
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
| `workspace/` | ダイヤルプランが使う作業ディレクトリ。`mp3/` (MP3 音源) と `tmp/` (FAX 一時ファイル)。どちらもダッシュボードの「ファイル管理」から書き込める |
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
| 通話状況 | 通話ごとのチャネル、発信/相手番号、アプリケーション、経過時間。通話の切断と、着信中の通話への SIP 応答コード (下記「通話状況からの操作」) |
| エンドポイント | デバイス状態、通話数、端末が登録した連絡先 (遅延・User-Agent) |
| 発信 | エンドポイント・機能・発信先・ファイルを選んで発信 (下記「画面からの発信」) |
| ファイル管理 | 別タブ「ファイル管理」で、`mp3` と `tmp` のファイルの一覧・アップロード・削除 (下記「ファイル管理」) |

- **待受は既定で `127.0.0.1` のみ**です。別マシンから見る場合は SSH ポートフォワードを使います:
  `ssh -L 8181:localhost:8181 <ホスト>` → ブラウザで `http://localhost:8181/`
- 待受アドレスは `DASHBOARD_BIND` (IPv4 またはホスト名。IPv6 は不可) で追加できます。カンマ区切りで複数指定でき、
  **`127.0.0.1` は常に待ち受けます** (ホスト上の `http://localhost:8181/` は使えたままです)。指定したアドレスは Host の許可にも加わります。
  `make install DASHBOARD_BIND=192.168.1.10` → `http://192.168.1.10:8181/` と `http://localhost:8181/`
  - `0.0.0.0` (全インターフェース) や、NAT・DNS 名 (別名) 経由でアクセスする場合は、ブラウザに入力する Host を
    `DASHBOARD_ALLOWED_HOSTS` (カンマ区切り、ポートは付けない) で明示します。
    `make install DASHBOARD_BIND=0.0.0.0 DASHBOARD_ALLOWED_HOSTS=pbx.example.com,192.168.1.10`
  - `0.0.0.0` を含めると、それ単独で待ち受けます (他のアドレスと併用するとポートが衝突するため)。
  - 不正な値 (ポートやスキーム付き、IPv6 など) は、起動時のエラーとして `make logs` に出力されます。
  - `network=host` のため、ホストのファイアウォールで `DASHBOARD_PORT` を開ける必要があります (例: `firewall-cmd --add-port=8181/tcp`)。
    **通信は HTTP のため暗号化されず、認証もありません。** 信頼できるネットワークに限定してください (下記「セキュリティ上の注意」)。
- ポートは `DASHBOARD_PORT` で変更します (既定 8181)。`network=host` のため、ホスト側で空いているポートを指定してください。
  `make install DASHBOARD_PORT=8282`
- 状態の取得と発信は Asterisk の **AMI** で行います (ARI/HTTP は使いません)。`entrypoint.sh` が `manager.conf` を
  起動のたびに生成します。`127.0.0.1:5038` のみ・ランダムなパスワードで、権限は参照系 (`system,call,reporting`) と
  発信 (`originate`)・通話の操作 (`call`: Redirect / Setvar。切断の Hangup / PJSIPHangup は `system`) だけです。`command` / `config` は許可しません。`conf/` に `manager.conf` を置く必要はありません。
- ダッシュボードが異常終了しても Asterisk は止まらず、5 秒後に自動再起動します (`make logs` に `dashboard:` で出力)。
- ブラウザには AMI の生データを渡さず、表示項目だけを転送します (AMI の応答にはパスワードが含まれるため)。
  Host / Origin を検証し、許可していない Host (既定は `localhost` / `127.0.0.1` のみ) や他サイトからの WebSocket 接続は拒否します。
- 通話履歴 (終了した通話) は保持しません。現在の状態のみ表示します。

### 画面からの発信
「発信」パネルで **エンドポイント (発信元) / 機能 / 発信先 / ファイル** を選んで実行します。
`call_mp3.py` `send_fax.py` (ARI 版) と同じ動作を、AMI の `Originate` で行います。

| 機能 | ダイヤルプラン | 選ぶファイル |
|---|---|---|
| MP3 再生 | `func_mp3_ncs` (`ARG1` に MP3 名) | `workspace/mp3/*.mp3` |
| FAX 送信 | `func_send_fax` (`TIFF_FILENAME` に TIFF 名、発信者番号はエンドポイント名) | `workspace/tmp/*.tiff` |
| 外部通話 (DTMF 送出) | `func_external_call` | なし |

- 実行前に確認が表示されます。応答または失敗 (話中・輻輳・応答なし) が確定するまで最大 40 秒待ち、結果を画面に出します。
  応答した通話は「通話状況」に表示されます。
- ファイル名は拡張子を除いて表示します。ダイヤルプランが拡張子を付けて参照するため、`.mp3` / `.tiff` 以外や、
  使える文字 (`A-Z a-z 0-9 . _ -`) 以外を含む名前 (空白・日本語など) は一覧に出ません。
- 発信先は 2〜20 桁の数字のみです (ダイヤルプランの `_X.` が 2 文字以上に一致するため)。`anonymous` は発信元に選べません。
- 機能を足すときは `dashboard/src/shared/call-functions.ts` (表示) と `dashboard/src/server/originate.ts`
  (コンテキスト・変数) の両方に追加します。ブラウザはコンテキスト名を送れず、サーバが機能 ID から決めます。
- 受付けた発信は `make logs` に `dashboard: originate ...` として記録されます。
- ファイルの置き場は環境変数 `MEDIA_MP3_DIR` / `MEDIA_FAX_DIR` で変更できます
  (既定は `/opt/asterisk/workspace/mp3` と `/opt/asterisk/workspace/tmp`)。

**セキュリティ上の注意:** 発信・切断・応答コードの返信・ファイルのアップロードと削除は認証なしで `http://localhost:8181/` から実行できます。待受は既定で 127.0.0.1 のみですが
(`DASHBOARD_BIND` で変更すると、そのネットワークの誰でも操作できます)、
`network=host` のため **このホストにログインできる利用者は誰でも発信・切断できます** (実回線の通話料金が発生)。
共有のホストでは SSH ポートフォワードを使う利用者を限定するか、AMI の `write` から `originate` と `call` を外してください。
Host / Origin の検証、JSON (アップロードは octet-stream) 以外の拒否、本文サイズ上限、同時発信数の上限 (発信 3 件・通話操作 5 件)、
エンドポイント・ファイルの実在確認、入力文字の制限を行っています。

### ファイル管理 (アップロード・削除)
画面上部の **「ファイル管理」タブ**で、発信で使うファイルを管理します。`mp3` と `tmp` の 2 つの置き場ごとに、一覧 (名前・サイズ・更新日時)・アップロード・削除ができます。

| 置き場 | 実体 (既定) | アップロードできる形式 | 一覧・削除の対象 |
|---|---|---|---|
| mp3 | `workspace/mp3` (`MEDIA_MP3_DIR`) | MP3 (`.mp3`) のみ。上限 200 MiB | `*.mp3` |
| tmp | `workspace/tmp` (`MEDIA_FAX_DIR`) | PDF (`.pdf`) / TIFF (`.tiff` `.tif`)。上限 50 MiB | `*.pdf` `*.tiff` `*.tif` (受信した FAX の PDF を含む) |

- **PDF は TIFF (G4) へ変換して保存**します。画質は変換時に選びます (`workspace/orgpdf/pdf2tiff_*.sh` と同じ ghostscript の引数)。
  元の PDF は保存しません。TIFF は変換せずそのまま保存します (`.tif` は `.tiff` に統一)。

  | 画質 | 解像度 (dpi) |
  |---|---|
  | normal | 204x98 |
  | fine (既定) | 204x196 |
  | superfine | 204x392 |

  用紙サイズは指定せず `-dPDFFitPage` に任せます (`pdf2tiff_*.sh` と同じ)。変換は 1 件ずつ、最大 120 秒です。
- **保存名**は拡張子を除いて画面で変更できます。ダイヤルプランが拡張子を付けて参照するため、使える文字は `A-Z a-z 0-9 . _ -` だけです
  (日本語や空白を含む名前は、`_` に置き換えた名前が初期値になります)。同名のファイルがある場合は上書きせず、エラーにします。
- **中身も検査**します。拡張子が合っていても、先頭バイトが MP3 / PDF / TIFF でなければ拒否します。
  なお TIFF は形式 (TIFF であること) だけを見ます。FAX として送れる内容 (G3 / G4 の 1 ビット画像など) かは検査しません。
- **削除は複数選択**できます (表のチェックボックス、見出しのチェックで全選択)。実行前に確認が表示され、一度に 100 件までです。
  一部が失敗しても残りは削除し、失敗した名前と理由を表示します。一覧に出ているファイルだけが対象で、シンボリックリンクは削除しません。
- 一覧に出るのは、上の拡張子で、名前が `A-Z a-z 0-9 . _ -` だけの通常ファイルです (「発信」の選択肢と同じ規則)。
  それ以外のファイル (日本語名など) は画面から見えず、削除もできません。
- アップロード・削除は `make logs` に `dashboard: upload ...` / `dashboard: delete ...` として記録されます。
- **コンテナからの書き込みが必要です。** `mp3/` はかつて読み取り専用でしたが、書き込み可 (`:Z,U`) にしました。
  Quadlet とイメージ (ghostscript) の更新のため、`make build && make install` を実行してください。
  `U` により `workspace/mp3` もホスト上の所有者が変わります。ホストから直接触るときは `podman unshare` を使います (`tmp/` と同じ)。

### 通話状況からの操作 (切断・SIP 応答コード)
「通話状況」の各通話に **切断** ボタンがあります (通話を構成する全チャネルを切断。実行前に確認)。
呼出中 (応答前) の通話の切断は、発信側のチャネルには SIP の **CANCEL** として送られます。

**着信中の通話には、SIP 応答コード (100〜699) を返せます。** ただし Asterisk が送れるコードには制限があり、
画面とサーバが同じ規則で検査して、送れないコードは理由を表示して拒否します。

| 応答コード | 動作 |
|---|---|
| 400〜699 | 任意のコードを最終応答として返し、着信を終了 (AMI `PJSIPHangup`) |
| 180 / 183 | 暫定応答を返す。着信は保留のままで、続けて別のコードを返せる |
| 200 | 応答して通話状態にする (600 秒後に自動切断。それまでに画面から切断可) |
| 302 | 転送先 (`sip:user@host`) を Contact に入れて返し、着信を終了 |
| 上記以外の 1xx / 2xx / 3xx | 送れない (100 は Asterisk が自動で返すため) |
| **空欄** | 応答コードを返さず **CANCEL (切断)** にする。着信側 (UAS) には CANCEL が無いため、Asterisk 既定の 603 で終わる |

**着信を応答待ちにするダイヤルプランが必要です。** 既存のアカウント用ダイヤルプランは着信を即座に応答するため、
「着信中」の状態がありません。対象にしたい着信は `conf/extensions.conf` の `func_incoming_hold`
(`Ringing()` → 60 秒待機 → 未操作なら 480 で終了) へ移してください。
**`conf/extensions_account_*.conf` は自動では変更していません。** 例:

```
[125401]
exten => _X.,1,Goto(func_incoming_hold,${EXTEN},1)
```

- 応答コードを返せるのは、`func_incoming_hold` (または `func_incoming_respond`) にある、未応答の PJSIP チャネルだけです。
  発信側のチャネルや応答済みの通話には返せません。ブラウザはチャネル名を送るだけで、サーバが現在の状態と
  完全一致するものだけを操作します (正規表現指定も不可)。
- `PJSIPHangup` は対象が不適切でも `Success` を返すため、サーバは通話の終了 (Hangup イベント) を最大 3 秒待って、
  実際に返せたかを画面に出します。
- 180 / 183 / 200 は `func_incoming_respond` へ AMI `Redirect` して実行します。302 の転送先は
  チャネル変数 `INCOMING_REDIRECT_TARGET` に入れます (`sip:` URI の形式のみ許可)。
- 実行は `make logs` に `dashboard: respond ...` / `dashboard: hangup ...` として記録されます。

### ダッシュボードの開発
`dashboard/` で `pnpm` を使います (Node.js 24 以降)。

```bash
cd dashboard
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 型チェック / Biome / テスト
pnpm build                                 # dist/ にサーバとブラウザ用をビルド
```

画面は `pnpm dev` (Vite) で確認できます (「発信」パネルは動きません: `/api` を中継せず、Origin 検証が開発サーバの Origin を拒否するため)。`/ws` はコンテナ内ではなく `127.0.0.1:8181` へ中継されるため、
稼働中のダッシュボードが必要です。

## 注意
- Asterisk は `TZ` を無視して UTC で時刻を出力します (ログや `core show settings` の時刻が JST と 9 時間ずれます)。
  ダッシュボードは Asterisk の時刻表記に依存しない方式で稼働時間を求めています。
- `data/` 配下は Quadlet の `:U` により subuid 所有になります。参照・削除は `podman unshare` を使います。
  例: `podman unshare cat data/etc/pjsip.conf` → `podman exec asterisk asterisk -rx 'pjsip show transports'`
- ダイヤルプランは `/opt/asterisk/workspace/{mp3,tmp}` を参照します。Quadlet がホストの `workspace/{mp3,tmp}` を
  同じパスで (書き込み可で) マウントします。
- 起動ログに `Unable to load config file 'cdr.conf'` などの ERROR が多数出ます。サンプル設定を投入しないため、
  未配置の設定ファイルが組み込みの既定値で動作しているだけで、動作には影響しません。
  気になる場合は、該当ファイルを `conf/` に追加してください。
- `acl.conf` の `acl_default` は全アドレスを許可しています (`anonymous` エンドポイントが参照)。
  インターネットへ公開する場合は `permit` を必要な範囲に絞ってください。
- `network=host` のため、FW で 5060/udp,tcp と RTP 10000-20000/udp を必要範囲だけ許可してください。
- ストレージ設定は `CONTAINERS_STORAGE_CONF=$PWD/.podman/storage.conf`。手動で `podman` を使う場合は export してください。
