# Asterisk コンテナ用 Makefile (Podman + Quadlet / rootless)
#   make build    : イメージをビルド
#   make save     : images/ に tar 保存 (別マシンへ持ち出し用)
#   make load     : images/ の tar を読み込む
#   make install  : Quadlet ユニットを配置し systemctl --user で有効化・起動
#   make cleanup  : 未使用の過去 build イメージ (<none>) を削除
#   make help     : 一覧
SHELL := /bin/bash
.DEFAULT_GOAL := help

# --- 設定 -------------------------------------------------------------
NAME     ?= asterisk
ALPINE   ?= 3.25
TZ       ?= Asia/Tokyo
# ダッシュボードの待受ポート (network=host のためホスト側で空いているポートを指定)
DASHBOARD_PORT ?= 8181
# ダッシュボードの待受アドレス (IPv4 またはホスト名、カンマ区切りで複数可。127.0.0.1 は常に待ち受ける。0.0.0.0 で全インターフェース)
DASHBOARD_BIND ?= 127.0.0.1
# 上記に加えて Host ヘッダで許可する IPv4 / ホスト名 (カンマ区切り、ポートは付けない)。0.0.0.0 や NAT・DNS 名で公開するときに指定
DASHBOARD_ALLOWED_HOSTS ?=
# 空なら実行環境のアーキテクチャでビルド。例: PLATFORM=linux/amd64 (要 qemu-user-static)
PLATFORM ?=

PROJECT_DIR  := $(CURDIR)
IMAGES_DIR   := $(PROJECT_DIR)/images
DATA_DIR     ?= $(PROJECT_DIR)/data
WORKSPACE_DIR ?= $(PROJECT_DIR)/workspace
# podman のイメージストレージをプロジェクト配下に置く (OS 側の容量を圧迫しない)
STORAGE_ROOT := $(PROJECT_DIR)/.podman/storage
STORAGE_CONF := $(PROJECT_DIR)/.podman/storage.conf
export CONTAINERS_STORAGE_CONF := $(STORAGE_CONF)

QUADLET_DIR  ?= $(HOME)/.config/containers/systemd
UNIT         := $(NAME).service

# --- アーキテクチャ判定 ------------------------------------------------
ARCH_RAW := $(if $(PLATFORM),$(word 2,$(subst /, ,$(PLATFORM))),$(shell uname -m))
ARCH     := $(strip $(patsubst x86_64,amd64,$(patsubst aarch64,arm64,$(ARCH_RAW))))
PLATFORM_OPT := $(if $(PLATFORM),--platform $(PLATFORM))

TAG_ARCH := localhost/$(NAME):latest-$(ARCH)
TAG      := localhost/$(NAME):latest
ARCHIVE  := $(IMAGES_DIR)/$(NAME)-$(ARCH).tar

.PHONY: help storage build save load install uninstall start stop restart status logs cli shell clean cleanup
help: ## このヘルプを表示
	@grep -E '^[a-z][a-z ]*:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-20s %s\n", $$1, $$2}'
	@echo; echo "  ARCH=$(ARCH)  STORAGE=$(STORAGE_ROOT)"

storage: ## podman ストレージ設定 (.podman/storage.conf) を生成
	@mkdir -p $(STORAGE_ROOT)
	@printf '[storage]\ndriver = "overlay"\ngraphroot = "%s"\nrunroot = "/run/user/%s/containers"\n' \
	  "$(STORAGE_ROOT)" "$$(id -u)" > $(STORAGE_CONF)

build: storage ## イメージをビルド (docker 形式: HEALTHCHECK を有効化)
	podman build --format docker $(PLATFORM_OPT) --build-arg ALPINE_VERSION=$(ALPINE) \
	  -t $(TAG_ARCH) -t $(TAG) -f Containerfile .
	@podman run --rm $(TAG) asterisk -V

save: ## images/ に tar 保存 (アーキ別ファイル名)
	@mkdir -p $(IMAGES_DIR)
	podman save --format docker-archive -o $(ARCHIVE) $(TAG_ARCH)
	@ls -lh $(ARCHIVE)

load: storage ## images/ の tar を読み込み (共通タグ latest も付与)
	podman load -i $(ARCHIVE)
	podman tag $(TAG_ARCH) $(TAG)

install: storage ## Quadlet 配置 → systemctl --user で有効化・起動
	@mkdir -p $(DATA_DIR)/{etc,lib,spool,log} $(WORKSPACE_DIR)/{mp3,tmp} $(QUADLET_DIR)
	@podman image exists $(TAG) || { echo "イメージ $(TAG) がありません。make build か make load を先に実行してください"; exit 1; }
	sed -e 's|@NAME@|$(NAME)|g' -e 's|@TAG@|$(TAG)|g' \
	    -e 's|@PROJECT_DIR@|$(PROJECT_DIR)|g' -e 's|@DATA_DIR@|$(DATA_DIR)|g' \
	    -e 's|@WORKSPACE_DIR@|$(WORKSPACE_DIR)|g' -e 's|@TZ@|$(TZ)|g' -e 's|@DASHBOARD_PORT@|$(DASHBOARD_PORT)|g' \
	    -e 's|@DASHBOARD_BIND@|$(DASHBOARD_BIND)|g' -e 's|@DASHBOARD_ALLOWED_HOSTS@|$(DASHBOARD_ALLOWED_HOSTS)|g' \
	    -e 's|@STORAGE_CONF@|$(STORAGE_CONF)|g' \
	    asterisk.container.in > $(QUADLET_DIR)/$(NAME).container
	systemctl --user daemon-reload
	systemctl --user start $(UNIT)
	@echo "起動時の自動開始(ログアウト後も維持)には: loginctl enable-linger $$USER"

uninstall: ## Quadlet 削除 (data/ images/ は残す)
	-systemctl --user stop $(UNIT)
	rm -f $(QUADLET_DIR)/$(NAME).container
	systemctl --user daemon-reload

start stop restart: ## systemctl --user start|stop|restart
	systemctl --user $@ $(UNIT)

status: ## systemctl --user status
	systemctl --user status $(UNIT) --no-pager

logs: ## journalctl --user でログ追跡
	journalctl --user -u $(UNIT) -f

cli: ## Asterisk CLI に接続
	podman exec -it $(NAME) asterisk -rvv

shell: ## コンテナ内シェル
	podman exec -it $(NAME) sh

clean: ## イメージ削除 (images/ と data/ は残す)
	-podman rmi $(TAG) $(TAG_ARCH)

cleanup: storage ## 未使用の過去 build イメージ(<none>)を削除 (タグ付き・使用中は残す)
	@echo "削除対象 (dangling イメージ):"
	@podman images --filter dangling=true
	podman image prune -f
	@echo "--- 現在のイメージ ---"
	@podman images
