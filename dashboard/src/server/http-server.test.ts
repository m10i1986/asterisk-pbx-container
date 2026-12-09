import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { WebSocket } from "ws";

import type { AmiClient } from "./ami-client.ts";
import { Collector } from "./collector.ts";
import type { Config } from "./config.ts";
import { DashboardServer, loadStaticEntries } from "./http-server.ts";

let server: DashboardServer;
let port = 0;

function hostHeader(): string {
    return `127.0.0.1:${port}`;
}

type SimpleResponse = { status: number; headers: http.IncomingHttpHeaders };

// fetch は Host ヘッダを上書きできないため、node:http で任意の Host を送る
function request(pathName: string, headers: Record<string, string> = {}): Promise<SimpleResponse> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            { host: "127.0.0.1", port, path: pathName, headers: { Host: hostHeader(), ...headers } },
            (response) => {
                response.resume();
                resolve({ status: response.statusCode ?? 0, headers: response.headers });
            },
        );
        req.on("error", reject);
        req.end();
    });
}

before(async () => {
    const webRoot = await mkdtemp(path.join(tmpdir(), "dashboard-web-"));
    await writeFile(path.join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    // 起動ごとに空きポートを得るため、いったん 0 で待ち受けて実ポートを取得する
    const config: Config = {
        bind: "127.0.0.1",
        port: 0,
        amiHost: "127.0.0.1",
        amiPort: 5038,
        amiUser: "dashboard",
        amiSecret: "unused",
        allowedHosts: [],
    };
    const fakeAmi = Object.assign(new EventEmitter(), { isConnected: false });
    const collector = new Collector(fakeAmi as unknown as AmiClient);
    server = new DashboardServer(config, collector, webRoot, await loadStaticEntries(webRoot));
    await server.listen();
    port = (server.address() as AddressInfo).port;
    config.allowedHosts.push(`127.0.0.1:${port}`);
});

after(async () => {
    await server.close();
});

test("許可した Host では index.html を返す", async () => {
    const response = await request("/");
    assert.equal(response.status, 200);
    assert.match(String(response.headers["content-security-policy"] ?? ""), /default-src 'none'/);
});

test("想定外の Host は 403 (DNS rebinding 対策)", async () => {
    const response = await request("/", { Host: "evil.example" });
    assert.equal(response.status, 403);
});

test("対応表に無いパスは 404 (ディレクトリトラバーサル不可)", async () => {
    assert.equal((await request("/../../etc/passwd")).status, 404);
    assert.equal((await request("/%2e%2e/etc/passwd")).status, 404);
    assert.equal((await request("/assets/../index.html.bak")).status, 404);
});

function openSocket(origin?: string): Promise<"open" | "rejected"> {
    return new Promise((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
            headers: origin == null ? {} : { Origin: origin },
        });
        socket.on("open", () => {
            socket.close();
            resolve("open");
        });
        socket.on("error", () => resolve("rejected"));
    });
}

test("WebSocket: 他サイトの Origin は拒否し、同一 Origin は受け付ける", async () => {
    assert.equal(await openSocket("http://evil.example"), "rejected");
    assert.equal(await openSocket(`http://127.0.0.1:${port}`), "open");
});
