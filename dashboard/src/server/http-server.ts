import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer } from "ws";

import type { UploadResponseBody } from "../shared/file-manager.ts";
import type { ServerMessage } from "../shared/types.ts";

import { ApiError } from "./api-error.ts";
import type { CallController } from "./call-control.ts";
import type { Collector } from "./collector.ts";
import type { Config } from "./config.ts";
import type { FileManager } from "./file-manager.ts";
import type { Originator } from "./originate.ts";

const CONTENT_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
};

type StaticEntry = {
    // webRoot からの相対パス
    file: string;
    contentType: string;
    // ハッシュ付きの assets/ は長期キャッシュ可能
    isImmutable: boolean;
};

/**
 * webRoot 配下のファイルを列挙し、URL パス → ファイルの対応表を作る
 * リクエストのパスは対応表との完全一致でのみ解決する (ディレクトリトラバーサル対策)
 */
export async function loadStaticEntries(webRoot: string): Promise<Map<string, StaticEntry>> {
    const entries: Map<string, StaticEntry> = new Map();
    for (const file of await readdir(webRoot, { recursive: true })) {
        const contentType = CONTENT_TYPES[path.extname(file)];
        if (contentType == null) {
            continue;
        }
        const urlPath = `/${file.split(path.sep).join("/")}`;
        entries.set(urlPath, { file, contentType, isImmutable: urlPath.startsWith("/assets/") });
    }
    const index = entries.get("/index.html");
    if (index != null) {
        entries.set("/", index);
    }
    return entries;
}

/**
 * リクエスト本文を JSON として読む (サイズ上限あり)
 *
 * @throws {ApiError} 413: 上限超過 / 400: JSON として解釈できない
 */
function readJsonBody(request: http.IncomingMessage, maxBytes: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let isTooLarge = false;
        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (isTooLarge) {
                return;
            }
            if (size > maxBytes) {
                // 接続は切らず (413 を返せるように)、残りは読み捨てる
                isTooLarge = true;
                chunks.length = 0;
                reject(new ApiError("リクエストが大きすぎます", 413));
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => {
            if (isTooLarge) {
                return;
            }
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(new ApiError("JSON として解釈できません", 400));
            }
        });
        request.on("error", reject);
    });
}

const SECURITY_HEADERS: Record<string, string> = {
    "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
};

// API のリクエスト本文の上限
const MAX_BODY_BYTES = 4096;
// 複数ファイルの削除 (100 件 × 約 140 文字) を入れるための上限
const MAX_DELETE_BODY_BYTES = 32 * 1024;
// アップロード (最大 200 MiB) を低速な回線でも受け取れるよう、リクエスト全体の待ち時間を延ばす
const REQUEST_TIMEOUT_MS = 600_000;
const MAX_CLIENTS = 20;
// 画面更新の最小間隔
const BROADCAST_INTERVAL_MS = 500;
const HEARTBEAT_INTERVAL_MS = 30_000;

type LiveSocket = WebSocket & { isAlive?: boolean };

function listenOn(server: net.Server, port: number, host: string): Promise<void> {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
            server.off("error", reject);
            resolve();
        });
    });
}

/**
 * 静的ファイル配信と WebSocket (/ws) を提供するサーバ
 */
export class DashboardServer {
    private readonly server: http.Server;
    // 2 つ目以降の待受アドレス。接続を server へ渡す (http.Server は 1 アドレスしか待ち受けられないため)
    private readonly extraListeners: net.Server[] = [];
    private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    private broadcastTimer?: NodeJS.Timeout;
    private heartbeatTimer?: NodeJS.Timeout;

    constructor(
        private readonly config: Config,
        private readonly collector: Collector,
        private readonly originator: Originator,
        private readonly controller: CallController,
        private readonly files: FileManager,
        private readonly webRoot: string,
        private readonly staticEntries: Map<string, StaticEntry>,
    ) {
        this.server = http.createServer((request, response) => {
            void this.handleRequest(request, response);
        });
        this.server.requestTimeout = REQUEST_TIMEOUT_MS;
        this.server.on("upgrade", (request, socket, head) => this.handleUpgrade(request, socket, head));
        collector.on("change", () => this.scheduleBroadcast());
    }

    async listen(): Promise<void> {
        const [first, ...others] = this.config.bind;
        if (first == null) {
            throw new Error("no bind address");
        }
        await listenOn(this.server, this.config.port, first);
        // port=0 (テスト) でも、全アドレスで同じポートを使う
        const port = (this.server.address() as net.AddressInfo).port;
        try {
            for (const host of others) {
                const listener = net.createServer((socket) => this.server.emit("connection", socket));
                this.extraListeners.push(listener);
                await listenOn(listener, port, host);
            }
        } catch (error: unknown) {
            await this.close();
            throw error;
        }
        this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_INTERVAL_MS);
    }

    address(): ReturnType<http.Server["address"]> {
        return this.server.address();
    }

    close(): Promise<void> {
        clearTimeout(this.broadcastTimer);
        clearInterval(this.heartbeatTimer);
        for (const client of this.wss.clients) {
            client.terminate();
        }
        for (const listener of this.extraListeners) {
            listener.close();
        }
        return new Promise((resolve) => this.server.close(() => resolve()));
    }

    // DNS rebinding 対策: 想定外の Host を拒否する
    private isAllowedHost(request: http.IncomingMessage): boolean {
        const host = request.headers.host;
        return host != null && this.config.allowedHosts.includes(host);
    }

    // 他サイトからの WebSocket 接続 (CSWSH) を拒否する。Origin 無し (非ブラウザ) は許可
    private isAllowedOrigin(request: http.IncomingMessage): boolean {
        const origin = request.headers.origin;
        if (origin == null) {
            return true;
        }
        return this.isSameOrigin(origin);
    }

    private isSameOrigin(origin: string): boolean {
        return this.config.allowedHosts.some((host) => origin === `http://${host}`);
    }

    private async handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        const headers = { ...SECURITY_HEADERS };
        if (!this.isAllowedHost(request)) {
            response.writeHead(403, { ...headers, "Cache-Control": "no-store" }).end("Forbidden");
            return;
        }

        const url = new URL(request.url ?? "/", "http://localhost");
        if (url.pathname.startsWith("/api/")) {
            await this.handleApi(request, response, url, headers);
            return;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
            response.writeHead(405, { ...headers, Allow: "GET, HEAD" }).end("Method Not Allowed");
            return;
        }
        if (url.pathname === "/healthz") {
            response
                .writeHead(200, { ...headers, "Content-Type": "text/plain", "Cache-Control": "no-store" })
                .end("ok");
            return;
        }
        const entry = this.staticEntries.get(url.pathname);
        if (entry == null) {
            response.writeHead(404, headers).end("Not Found");
            return;
        }
        try {
            const body = await readFile(path.join(this.webRoot, entry.file));
            const cacheControl = entry.isImmutable ? "public, max-age=31536000, immutable" : "no-store";
            response.writeHead(200, { ...headers, "Content-Type": entry.contentType, "Cache-Control": cacheControl });
            response.end(request.method === "HEAD" ? undefined : body);
        } catch {
            response.writeHead(500, headers).end("Internal Server Error");
        }
    }

    private async handleApi(
        request: http.IncomingMessage,
        response: http.ServerResponse,
        url: URL,
        headers: Record<string, string>,
    ): Promise<void> {
        const pathName = url.pathname;
        const sendJson = (status: number, body: unknown, extra: Record<string, string> = {}): void => {
            response
                .writeHead(status, {
                    ...headers,
                    ...extra,
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "no-store",
                })
                .end(JSON.stringify(body));
        };
        try {
            if (pathName === "/api/media") {
                if (request.method !== "GET") {
                    sendJson(405, { ok: false, message: "Method Not Allowed" }, { Allow: "GET" });
                    return;
                }
                sendJson(200, await this.originator.listMedia());
                return;
            }
            if (pathName === "/api/originate") {
                sendJson(200, await this.originator.originate(await this.readPostJson(request)));
                return;
            }
            if (pathName === "/api/calls/respond") {
                sendJson(200, await this.controller.respond(await this.readPostJson(request)));
                return;
            }
            if (pathName === "/api/calls/hangup") {
                sendJson(200, await this.controller.hangup(await this.readPostJson(request)));
                return;
            }
            if (pathName === "/api/files") {
                if (request.method !== "GET") {
                    sendJson(405, { ok: false, message: "Method Not Allowed" }, { Allow: "GET" });
                    return;
                }
                sendJson(200, await this.files.list());
                return;
            }
            if (pathName === "/api/files/upload") {
                sendJson(200, await this.handleUpload(request, url));
                return;
            }
            if (pathName === "/api/files/delete") {
                sendJson(200, await this.files.delete(await this.readPostJson(request, MAX_DELETE_BODY_BYTES)));
                return;
            }
            sendJson(404, { ok: false, message: "Not Found" });
        } catch (error: unknown) {
            if (error instanceof ApiError) {
                // 405 は POST 専用 API に GET などが来たとき (readPostJson)
                sendJson(
                    error.status,
                    { ok: false, message: error.message },
                    error.status === 405 ? { Allow: "POST" } : {},
                );
                return;
            }
            console.error("dashboard: api error", error instanceof Error ? error.message : error);
            sendJson(500, { ok: false, message: "内部エラーが発生しました" });
        }
    }

    /**
     * 状態を変える API (POST) の共通の検査
     *
     * @throws {ApiError} 405: POST 以外 / 403: Origin 不一致 / 415: 想定外の Content-Type
     */
    private assertPostRequest(request: http.IncomingMessage, contentType: RegExp, expected: string): void {
        if (request.method !== "POST") {
            throw new ApiError("Method Not Allowed", 405);
        }
        // 他サイトのフォーム送信 (CSRF) を拒否する
        // ブラウザは POST に必ず Origin を付けるため、無い・異なる場合は拒否する
        const origin = request.headers.origin;
        if (origin == null || !this.isSameOrigin(origin)) {
            throw new ApiError("Forbidden", 403);
        }
        // text/plain などの「単純リクエスト」を拒否し、想定した形式だけを受け付ける
        if (!contentType.test(request.headers["content-type"] ?? "")) {
            throw new ApiError(`Content-Type は ${expected} にしてください`, 415);
        }
    }

    /**
     * JSON を受け取る API (POST) の共通の検査をして、本文の JSON を返す
     *
     * @throws {ApiError} 405・403・415: assertPostRequest と同じ / 413・400: 本文の不備
     */
    private async readPostJson(request: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
        this.assertPostRequest(request, /^application\/json(?:;|$)/i, "application/json");
        return readJsonBody(request, maxBytes);
    }

    /**
     * ファイルのアップロード (POST)。本文は生のバイト列 (application/octet-stream) で、条件はクエリで受け取る
     * 保存せずに拒否した本文は、応答を返せるよう読み捨てる
     */
    private async handleUpload(request: http.IncomingMessage, url: URL): Promise<UploadResponseBody> {
        try {
            this.assertPostRequest(request, /^application\/octet-stream(?:;|$)/i, "application/octet-stream");
            const length = request.headers["content-length"];
            return await this.files.upload(
                {
                    kind: url.searchParams.get("kind"),
                    name: url.searchParams.get("name"),
                    quality: url.searchParams.get("quality"),
                },
                length != null && /^\d+$/.test(length) ? Number(length) : undefined,
                request,
            );
        } catch (error: unknown) {
            request.resume();
            throw error;
        }
    }

    private handleUpgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void {
        const url = new URL(request.url ?? "/", "http://localhost");
        const isAllowed =
            url.pathname === "/ws" &&
            this.isAllowedHost(request) &&
            this.isAllowedOrigin(request) &&
            this.wss.clients.size < MAX_CLIENTS;
        if (!isAllowed) {
            socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        this.wss.handleUpgrade(request, socket, head, (client: LiveSocket) => {
            client.isAlive = true;
            client.on("pong", () => {
                client.isAlive = true;
            });
            // クライアントからのメッセージは使わない
            client.on("message", () => undefined);
            client.on("error", () => client.terminate());
            this.send(client);
        });
    }

    private heartbeat(): void {
        for (const client of this.wss.clients as Set<LiveSocket>) {
            if (client.isAlive === false) {
                client.terminate();
                continue;
            }
            client.isAlive = false;
            client.ping();
        }
    }

    private scheduleBroadcast(): void {
        if (this.broadcastTimer != null) {
            return;
        }
        this.broadcastTimer = setTimeout(() => {
            this.broadcastTimer = undefined;
            for (const client of this.wss.clients) {
                this.send(client);
            }
        }, BROADCAST_INTERVAL_MS);
    }

    private send(client: WebSocket): void {
        if (client.readyState !== WebSocket.OPEN) {
            return;
        }
        const message: ServerMessage = { type: "snapshot", state: this.collector.getState() };
        client.send(JSON.stringify(message));
    }
}
