import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer } from "ws";

import type { ServerMessage } from "../shared/types.ts";

import { ApiError } from "./api-error.ts";
import type { CallController } from "./call-control.ts";
import type { Collector } from "./collector.ts";
import type { Config } from "./config.ts";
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
function readJsonBody(request: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let isTooLarge = false;
        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (isTooLarge) {
                return;
            }
            if (size > MAX_BODY_BYTES) {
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
const MAX_CLIENTS = 20;
// 画面更新の最小間隔
const BROADCAST_INTERVAL_MS = 500;
const HEARTBEAT_INTERVAL_MS = 30_000;

type LiveSocket = WebSocket & { isAlive?: boolean };

/**
 * 静的ファイル配信と WebSocket (/ws) を提供するサーバ
 */
export class DashboardServer {
    private readonly server: http.Server;
    private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    private broadcastTimer?: NodeJS.Timeout;
    private heartbeatTimer?: NodeJS.Timeout;

    constructor(
        private readonly config: Config,
        private readonly collector: Collector,
        private readonly originator: Originator,
        private readonly controller: CallController,
        private readonly webRoot: string,
        private readonly staticEntries: Map<string, StaticEntry>,
    ) {
        this.server = http.createServer((request, response) => {
            void this.handleRequest(request, response);
        });
        this.server.on("upgrade", (request, socket, head) => this.handleUpgrade(request, socket, head));
        collector.on("change", () => this.scheduleBroadcast());
    }

    listen(): Promise<void> {
        return new Promise((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(this.config.port, this.config.bind, () => {
                this.server.off("error", reject);
                resolve();
            });
            this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_INTERVAL_MS);
        });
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
            await this.handleApi(request, response, url.pathname, headers);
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
        pathName: string,
        headers: Record<string, string>,
    ): Promise<void> {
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
     * 状態を変える API (POST) の共通の検査をして、本文の JSON を返す
     *
     * @throws {ApiError} 405: POST 以外 / 403: Origin 不一致 / 415: JSON 以外 / 413・400: 本文の不備
     */
    private async readPostJson(request: http.IncomingMessage): Promise<unknown> {
        if (request.method !== "POST") {
            throw new ApiError("Method Not Allowed", 405);
        }
        // 他サイトのフォーム送信 (CSRF) を拒否する
        // ブラウザは POST に必ず Origin を付けるため、無い・異なる場合は拒否する
        const origin = request.headers.origin;
        if (origin == null || !this.isSameOrigin(origin)) {
            throw new ApiError("Forbidden", 403);
        }
        // text/plain などの「単純リクエスト」を拒否し、JSON だけを受け付ける
        if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] ?? "")) {
            throw new ApiError("Content-Type は application/json にしてください", 415);
        }
        return readJsonBody(request);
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
