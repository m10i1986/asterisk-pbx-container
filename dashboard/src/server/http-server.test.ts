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
import { type CallControlAmi, CallController } from "./call-control.ts";
import { Collector } from "./collector.ts";
import type { Config } from "./config.ts";
import { DashboardServer, loadStaticEntries } from "./http-server.ts";
import { type OriginateAmi, Originator } from "./originate.ts";

let server: DashboardServer;
let port = 0;
// Originate として AMI へ送られた内容
const sentActions: Array<{ action: string; params: Record<string, string> }> = [];

function hostHeader(): string {
    return `127.0.0.1:${port}`;
}

type SimpleResponse = { status: number; headers: http.IncomingHttpHeaders; body: string };

// fetch は Host ヘッダを上書きできないため、node:http で任意の Host を送る
function request(
    pathName: string,
    headers: Record<string, string> = {},
    options: { method?: string; body?: string } = {},
): Promise<SimpleResponse> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: "127.0.0.1",
                port,
                path: pathName,
                method: options.method ?? "GET",
                headers: { Host: hostHeader(), ...headers },
            },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () =>
                    resolve({
                        status: response.statusCode ?? 0,
                        headers: response.headers,
                        body: Buffer.concat(chunks).toString("utf8"),
                    }),
                );
            },
        );
        req.on("error", reject);
        req.end(options.body);
    });
}

function postOriginate(body: unknown, headers: Record<string, string> = {}): Promise<SimpleResponse> {
    return request(
        "/api/originate",
        { Origin: `http://${hostHeader()}`, "Content-Type": "application/json", ...headers },
        { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) },
    );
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
        mp3Dir: "",
        faxDir: "",
        allowedHosts: [],
    };
    const fakeAmi = Object.assign(new EventEmitter(), { isConnected: false });
    const collector = new Collector(fakeAmi as unknown as AmiClient);

    const mp3Dir = await mkdtemp(path.join(tmpdir(), "dashboard-mp3-"));
    const faxDir = await mkdtemp(path.join(tmpdir(), "dashboard-fax-"));
    await writeFile(path.join(mp3Dir, "shine.mp3"), "");
    await writeFile(path.join(faxDir, "fax_tx.tiff"), "");
    // Originate を受けたら、次のイベントとして OriginateResponse を返す AMI
    const originateAmi = Object.assign(new EventEmitter(), {
        isConnected: true,
        send: async (action: string, params: Record<string, string> = {}) => {
            sentActions.push({ action, params });
            setImmediate(() =>
                originateAmi.emit("event", { Event: "OriginateResponse", ActionID: "1", Response: "Success" }),
            );
            return { response: { Response: "Success", ActionID: "1" }, events: [] };
        },
    });
    const originator = new Originator(
        originateAmi as unknown as OriginateAmi,
        () => ["125401", "anonymous"],
        { mp3Dir, faxDir },
        () => undefined,
    );
    // 着信保留中のチャネルが 1 つある状態の通話一覧。Hangup 系のアクションには終了イベントを返す
    const controlAmi = Object.assign(new EventEmitter(), {
        isConnected: true,
        send: async (action: string, params: Record<string, string> = {}) => {
            sentActions.push({ action, params });
            if (action === "PJSIPHangup" || action === "Hangup") {
                setImmediate(() => controlAmi.emit("event", { Event: "Hangup", Channel: params.Channel }));
            }
            return { response: { Response: "Success" }, events: [] };
        },
    });
    const controller = new CallController(
        controlAmi as unknown as CallControlAmi,
        () => [
            {
                id: "L1",
                durationSec: 1,
                channels: [
                    {
                        channel: "PJSIP/125401-00000001",
                        state: "Ring",
                        callerIdNumber: "",
                        callerIdName: "",
                        connectedNumber: "",
                        connectedName: "",
                        exten: "125401",
                        context: "func_incoming_hold",
                        application: "Wait",
                        durationSec: 1,
                    },
                ],
            },
        ],
        () => undefined,
        500,
    );
    server = new DashboardServer(config, collector, originator, controller, webRoot, await loadStaticEntries(webRoot));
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

test("GET /api/media は選択できるファイル名 (拡張子なし) を返す", async () => {
    const response = await request("/api/media");
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { mp3: ["shine"], tiff: ["fax_tx"] });
});

test("POST /api/originate: 正しい依頼は AMI Originate へ変換される", async () => {
    sentActions.length = 0;
    const response = await postOriginate({
        endpoint: "125401",
        function: "mp3",
        destination: "0312345678",
        media: "shine",
    });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).ok, true);
    assert.equal(sentActions.length, 1);
    assert.equal(sentActions[0]?.action, "Originate");
    assert.equal(sentActions[0]?.params.Channel, "PJSIP/0312345678@125401");
});

test("POST /api/originate: Origin が無い・異なる場合は 403 (CSRF 対策)", async () => {
    sentActions.length = 0;
    const payload = { endpoint: "125401", function: "mp3", destination: "0312345678", media: "shine" };
    const noOrigin = await request(
        "/api/originate",
        { "Content-Type": "application/json" },
        { method: "POST", body: JSON.stringify(payload) },
    );
    assert.equal(noOrigin.status, 403);
    assert.equal((await postOriginate(payload, { Origin: "http://evil.example" })).status, 403);
    assert.equal(sentActions.length, 0);
});

test("POST /api/originate: JSON 以外の Content-Type は 415、想定外の Host は 403", async () => {
    const payload = { endpoint: "125401", function: "mp3", destination: "0312345678", media: "shine" };
    assert.equal((await postOriginate(payload, { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await postOriginate(payload, { Host: "evil.example" })).status, 403);
});

test("POST /api/originate: 不正な入力は 400、大きすぎる本文は 413、JSON 以外は 400", async () => {
    sentActions.length = 0;
    assert.equal(
        (await postOriginate({ endpoint: "125401", function: "mp3", destination: "1,2", media: "shine" })).status,
        400,
    );
    assert.equal(
        (await postOriginate({ endpoint: "nope", function: "mp3", destination: "123", media: "shine" })).status,
        400,
    );
    assert.equal(
        (await postOriginate({ endpoint: "125401", function: "mp3", destination: "123", media: "../x" })).status,
        400,
    );
    assert.equal((await postOriginate("{not json")).status, 400);
    assert.equal((await postOriginate(JSON.stringify({ pad: "x".repeat(10_000) }))).status, 413);
    assert.equal(sentActions.length, 0);
});

function postJson(pathName: string, body: unknown, headers: Record<string, string> = {}): Promise<SimpleResponse> {
    return request(
        pathName,
        { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", ...headers },
        { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) },
    );
}

test("POST /api/calls/respond: 着信中のチャネルへ応答コードを返す", async () => {
    sentActions.length = 0;
    const response = await postJson("/api/calls/respond", { channel: "PJSIP/125401-00000001", code: 486 });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).ok, true);
    assert.deepEqual(sentActions, [
        { action: "PJSIPHangup", params: { Channel: "PJSIP/125401-00000001", Cause: "486" } },
    ]);
});

test("POST /api/calls/respond: 送れないコード・不明なチャネルは 400 / 404 で、AMI を呼ばない", async () => {
    sentActions.length = 0;
    assert.equal((await postJson("/api/calls/respond", { channel: "PJSIP/125401-00000001", code: 100 })).status, 400);
    assert.equal((await postJson("/api/calls/respond", { channel: "PJSIP/none-1", code: 486 })).status, 404);
    assert.equal((await postJson("/api/calls/respond", "{not json")).status, 400);
    assert.equal(sentActions.length, 0);
});

test("POST /api/calls/hangup: 通話 ID で切断する", async () => {
    sentActions.length = 0;
    const response = await postJson("/api/calls/hangup", { callId: "L1" });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).ok, true);
    assert.deepEqual(sentActions, [{ action: "Hangup", params: { Channel: "PJSIP/125401-00000001" } }]);
    assert.equal((await postJson("/api/calls/hangup", { callId: "nope" })).status, 404);
});

test("通話操作の API も Origin・Content-Type・本文サイズを検査する (CSRF 対策)", async () => {
    sentActions.length = 0;
    for (const pathName of ["/api/calls/respond", "/api/calls/hangup"]) {
        const payload = { channel: "PJSIP/125401-00000001", code: 486, callId: "L1" };
        assert.equal((await postJson(pathName, payload, { Origin: "http://evil.example" })).status, 403);
        assert.equal(
            (
                await request(
                    pathName,
                    { "Content-Type": "application/json" },
                    { method: "POST", body: JSON.stringify(payload) },
                )
            ).status,
            403,
        );
        assert.equal((await postJson(pathName, payload, { "Content-Type": "text/plain" })).status, 415);
        assert.equal((await postJson(pathName, payload, { Host: "evil.example" })).status, 403);
        assert.equal((await postJson(pathName, JSON.stringify({ pad: "x".repeat(10_000) }))).status, 413);
        const get = await request(pathName);
        assert.equal(get.status, 405);
        assert.equal(get.headers.allow, "POST");
    }
    assert.equal(sentActions.length, 0);
});

test("API は許可したメソッドだけ受け付ける", async () => {
    assert.equal((await request("/api/originate")).status, 405);
    assert.equal((await request("/api/media", {}, { method: "POST" })).status, 405);
    assert.equal((await request("/api/unknown")).status, 404);
});
