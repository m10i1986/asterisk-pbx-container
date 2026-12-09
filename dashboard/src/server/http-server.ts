import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer } from "ws";

import type { ServerMessage } from "../shared/types.ts";

import type { Collector } from "./collector.ts";
import type { Config } from "./config.ts";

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

const SECURITY_HEADERS: Record<string, string> = {
    "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
};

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
        return this.config.allowedHosts.some((host) => origin === `http://${host}`);
    }

    private async handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        const headers = { ...SECURITY_HEADERS };
        if (!this.isAllowedHost(request)) {
            response.writeHead(403, { ...headers, "Cache-Control": "no-store" }).end("Forbidden");
            return;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
            response.writeHead(405, { ...headers, Allow: "GET, HEAD" }).end("Method Not Allowed");
            return;
        }

        const url = new URL(request.url ?? "/", "http://localhost");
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
