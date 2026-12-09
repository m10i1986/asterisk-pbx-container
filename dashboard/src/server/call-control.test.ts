import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { isRespondableChannel, planResponse } from "../shared/call-control.ts";
import type { Call, CallChannel } from "../shared/types.ts";

import type { AmiResult } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import { ApiError } from "./api-error.ts";
import { type CallControlAmi, CallController, parseHangupRequest, parseRespondRequest } from "./call-control.ts";

function channel(overrides: Partial<CallChannel> = {}): CallChannel {
    return {
        channel: "PJSIP/125401-00000001",
        state: "Ring",
        callerIdNumber: "0312345678",
        callerIdName: "",
        connectedNumber: "",
        connectedName: "",
        exten: "125401",
        context: "func_incoming_hold",
        application: "Wait",
        durationSec: 3,
        ...overrides,
    };
}

function call(channels: CallChannel[] = [channel()], id = "L1"): Call {
    return { id, durationSec: 3, channels };
}

type Sent = { action: string; params: Record<string, string> };

type FakeOptions = {
    isConnected?: boolean;
    // true のとき、PJSIPHangup / Hangup / Transfer 後のチャネル終了イベントを返す
    emitsHangup?: boolean;
    // アクション名 → 失敗させるエラーメッセージ (チャネル名の指定があればそのチャネルだけ)
    failures?: Record<string, string>;
};

function createFakeAmi(options: FakeOptions = {}): { ami: CallControlAmi; sent: Sent[] } {
    const sent: Sent[] = [];
    const emitter = new EventEmitter();
    const ami = Object.assign(emitter, {
        isConnected: options.isConnected ?? true,
        send: async (action: string, params: Record<string, string> = {}): Promise<AmiResult> => {
            sent.push({ action, params });
            const failure = options.failures?.[action];
            if (failure != null) {
                throw new Error(failure);
            }
            const endsCall =
                action === "PJSIPHangup" ||
                action === "Hangup" ||
                (action === "Redirect" && params.Exten === "transfer");
            if (options.emitsHangup === true && endsCall) {
                setImmediate(() => emitter.emit("event", { Event: "Hangup", Channel: params.Channel } as AmiMessage));
            }
            return { response: { Response: "Success" }, events: [] };
        },
    });
    return { ami: ami as unknown as CallControlAmi, sent };
}

function createController(calls: Call[], options: FakeOptions = {}) {
    const { ami, sent } = createFakeAmi(options);
    const controller = new CallController(
        ami,
        () => calls,
        () => undefined,
        150,
    );
    return { controller, sent };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
    try {
        await promise;
    } catch (error: unknown) {
        assert.ok(error instanceof ApiError, `ApiError ではない: ${String(error)}`);
        return error;
    }
    throw new assert.AssertionError({ message: "拒否されるはずが成功した" });
}

test("planResponse: 400〜699 は任意のコードを最終応答として返せる", () => {
    for (const code of [400, 401, 404, 486, 487, 500, 503, 603, 699]) {
        assert.deepEqual(planResponse(code), { ok: true, plan: { kind: "final", code } }, String(code));
    }
});

test("planResponse: 180 / 183 / 200 / 302 だけ 100〜399 から送れる", () => {
    assert.deepEqual(planResponse(180), { ok: true, plan: { kind: "ringing" } });
    assert.deepEqual(planResponse(183), { ok: true, plan: { kind: "progress" } });
    assert.deepEqual(planResponse(200), { ok: true, plan: { kind: "answer" } });
    assert.deepEqual(planResponse(302), { ok: true, plan: { kind: "redirect" } });
    for (const code of [100, 101, 181, 199, 201, 204, 300, 301, 303, 399]) {
        const result = planResponse(code);
        assert.equal(result.ok, false, String(code));
        assert.ok(!result.ok && result.reason !== "", String(code));
    }
});

test("planResponse: 範囲外・整数以外・数値以外を拒否する", () => {
    for (const code of [99, 0, 700, -1, 486.5, Number.NaN, "486", null, undefined]) {
        assert.equal(planResponse(code).ok, false, String(code));
    }
});

test("isRespondableChannel: 保留コンテキストで未応答の PJSIP チャネルだけ", () => {
    assert.equal(isRespondableChannel(channel()), true);
    assert.equal(isRespondableChannel(channel({ state: "Ringing", context: "func_incoming_respond" })), true);
    assert.equal(isRespondableChannel(channel({ state: "Up" })), false);
    assert.equal(isRespondableChannel(channel({ context: "func_receive_fax" })), false);
    assert.equal(isRespondableChannel(channel({ context: "default" })), false);
    assert.equal(isRespondableChannel(channel({ channel: "Local/1@x-0001;1" })), false);
});

test("parseRespondRequest: 正しい依頼を受け付け、302 は転送先を必須にする", () => {
    assert.deepEqual(parseRespondRequest({ channel: "PJSIP/a-1", code: 486 }).request, {
        channel: "PJSIP/a-1",
        code: 486,
    });
    // 302 以外の転送先は無視する
    assert.equal(parseRespondRequest({ channel: "PJSIP/a-1", code: 486, target: "sip:x@y" }).request.target, undefined);
    assert.deepEqual(
        parseRespondRequest({ channel: "PJSIP/a-1", code: 302, target: "sip:user@example.com:5060" }).request,
        {
            channel: "PJSIP/a-1",
            code: 302,
            target: "sip:user@example.com:5060",
        },
    );
});

test("parseRespondRequest: 注入や想定外の値を拒否する", () => {
    const rejected: unknown[] = [
        null,
        [],
        "text",
        {},
        { channel: "", code: 486 },
        { channel: 1, code: 486 },
        { channel: "x".repeat(300), code: 486 },
        { channel: "PJSIP/a-1" },
        { channel: "PJSIP/a-1", code: "486" },
        { channel: "PJSIP/a-1", code: 100 },
        { channel: "PJSIP/a-1", code: 301 },
        { channel: "PJSIP/a-1", code: 302 },
        { channel: "PJSIP/a-1", code: 302, target: "" },
        { channel: "PJSIP/a-1", code: 302, target: "tel:0312345678" },
        { channel: "PJSIP/a-1", code: 302, target: "sip:a@b,c" },
        { channel: "PJSIP/a-1", code: 302, target: "sip:a@b/c" },
        { channel: "PJSIP/a-1", code: 302, target: "sip:a@b\r\nAction: Command" },
        { channel: "PJSIP/a-1", code: 302, target: "sip:a@b;transport=udp" },
        { channel: "PJSIP/a-1", code: 302, target: `sip:\${SHELL(id)}@b` },
    ];
    for (const body of rejected) {
        assert.throws(() => parseRespondRequest(body), ApiError, JSON.stringify(body));
    }
});

test("parseHangupRequest: callId だけを受け付ける", () => {
    assert.deepEqual(parseHangupRequest({ callId: "1700000000.1" }), { callId: "1700000000.1" });
    for (const body of [null, [], {}, { callId: "" }, { callId: 1 }, { callId: "x".repeat(300) }]) {
        assert.throws(() => parseHangupRequest(body), ApiError, JSON.stringify(body));
    }
});

test("respond: 4xx〜6xx は PJSIPHangup へ応答コードを渡し、終了を確認して ok にする", async () => {
    const { controller, sent } = createController([call()], { emitsHangup: true });
    const result = await controller.respond({ channel: "PJSIP/125401-00000001", code: 486 });
    assert.deepEqual(sent, [{ action: "PJSIPHangup", params: { Channel: "PJSIP/125401-00000001", Cause: "486" } }]);
    assert.equal(result.ok, true);
    assert.match(result.message, /486/);
});

test("respond: 通話が終了しなければ ok=false で確認を促す (PJSIPHangup は対象外でも Success を返すため)", async () => {
    const { controller } = createController([call()], { emitsHangup: false });
    const result = await controller.respond({ channel: "PJSIP/125401-00000001", code: 503 });
    assert.equal(result.ok, false);
    assert.match(result.message, /確認できませんでした/);
});

test("respond: 180 / 183 / 200 は応答待ちのダイヤルプランへ Redirect する", async () => {
    const expected: Array<[number, string]> = [
        [180, "ringing"],
        [183, "progress"],
        [200, "answer"],
    ];
    for (const [code, exten] of expected) {
        const { controller, sent } = createController([call()]);
        const result = await controller.respond({ channel: "PJSIP/125401-00000001", code });
        assert.deepEqual(sent, [
            {
                action: "Redirect",
                params: {
                    Channel: "PJSIP/125401-00000001",
                    Context: "func_incoming_respond",
                    Exten: exten,
                    Priority: "1",
                },
            },
        ]);
        assert.equal(result.ok, true, String(code));
    }
});

test("respond: 302 は転送先をチャネル変数へ設定してから transfer へ Redirect する", async () => {
    const { controller, sent } = createController([call()], { emitsHangup: true });
    const result = await controller.respond({
        channel: "PJSIP/125401-00000001",
        code: 302,
        target: "sip:user@example.com",
    });
    assert.deepEqual(
        sent.map((entry) => entry.action),
        ["Setvar", "Redirect"],
    );
    assert.deepEqual(sent[0]?.params, {
        Channel: "PJSIP/125401-00000001",
        Variable: "INCOMING_REDIRECT_TARGET",
        Value: "sip:user@example.com",
    });
    assert.equal(sent[1]?.params.Exten, "transfer");
    assert.equal(result.ok, true);
});

test("respond: 一覧に無いチャネルは 404、着信中でないチャネルは 409 で、AMI を呼ばない", async () => {
    const calls = [
        call([channel({ channel: "PJSIP/up-1", state: "Up" })], "L1"),
        call([channel({ channel: "PJSIP/other-2", context: "func_receive_fax" })], "L2"),
        call([channel({ channel: "PJSIP/ok-3" })], "L3"),
    ];
    const { controller, sent } = createController(calls, { emitsHangup: true });
    assert.equal((await rejection(controller.respond({ channel: "PJSIP/none-9", code: 486 }))).status, 404);
    // 正規表現として解釈される指定は、完全一致しないため 404
    assert.equal((await rejection(controller.respond({ channel: "/.*/", code: 486 }))).status, 404);
    assert.equal((await rejection(controller.respond({ channel: "PJSIP/up-1", code: 486 }))).status, 409);
    assert.equal((await rejection(controller.respond({ channel: "PJSIP/other-2", code: 486 }))).status, 409);
    assert.equal((await rejection(controller.respond({ channel: "PJSIP/ok-3", code: 100 }))).status, 400);
    assert.deepEqual(sent, []);
});

test("respond: AMI 未接続は 503、AMI の失敗は 502", async () => {
    const offline = createController([call()], { isConnected: false });
    assert.equal(
        (await rejection(offline.controller.respond({ channel: "PJSIP/125401-00000001", code: 486 }))).status,
        503,
    );

    const failing = createController([call()], { failures: { PJSIPHangup: "Permission denied" } });
    const error = await rejection(failing.controller.respond({ channel: "PJSIP/125401-00000001", code: 486 }));
    assert.equal(error.status, 502);
    assert.match(error.message, /Permission denied/);
});

test("respond: 同時実行が上限を超えたら 429", async () => {
    const calls = Array.from({ length: 6 }, (_, index) =>
        call([channel({ channel: `PJSIP/c-${index}` })], `L${index}`),
    );
    const { controller } = createController(calls, { emitsHangup: false });
    // 終了イベントが来ない間は 150 ミリ秒の待機が続くため、上限まで同時に埋められる
    const running = calls
        .slice(0, 5)
        .map((entry) => controller.respond({ channel: entry.channels[0]?.channel, code: 486 }));
    const error = await rejection(controller.respond({ channel: "PJSIP/c-5", code: 486 }));
    assert.equal(error.status, 429);
    await Promise.all(running);
});

test("hangup: 通話の全チャネルを切断し、終了を確認して ok にする", async () => {
    const calls = [
        call([channel({ channel: "PJSIP/a-1", state: "Up" }), channel({ channel: "PJSIP/b-2", state: "Up" })], "L1"),
        call([channel({ channel: "PJSIP/c-3" })], "L2"),
    ];
    const { controller, sent } = createController(calls, { emitsHangup: true });
    const result = await controller.hangup({ callId: "L1" });
    assert.deepEqual(
        sent.map((entry) => `${entry.action} ${entry.params.Channel}`),
        ["Hangup PJSIP/a-1", "Hangup PJSIP/b-2"],
    );
    assert.equal(result.ok, true);
    assert.equal(result.message, "通話を切断しました");
});

test("hangup: 存在しない通話は 404、AMI 未接続は 503、全て失敗なら 502", async () => {
    const { controller, sent } = createController([call()], { emitsHangup: true });
    assert.equal((await rejection(controller.hangup({ callId: "nope" }))).status, 404);
    assert.equal((await rejection(controller.hangup({ callId: "" }))).status, 400);
    assert.deepEqual(sent, []);

    const offline = createController([call()], { isConnected: false });
    assert.equal((await rejection(offline.controller.hangup({ callId: "L1" }))).status, 503);

    const failing = createController([call()], { failures: { Hangup: "Permission denied" } });
    assert.equal((await rejection(failing.controller.hangup({ callId: "L1" }))).status, 502);
});

test("hangup: すでに消えたチャネルは切断できたものとして扱う", async () => {
    const { controller } = createController([call()], { failures: { Hangup: "No such channel" } });
    const result = await controller.hangup({ callId: "L1" });
    assert.equal(result.ok, true);
});

test("hangup: 終了を確認できなければ ok=true のまま確認を促す", async () => {
    const { controller } = createController([call()], { emitsHangup: false });
    const result = await controller.hangup({ callId: "L1" });
    assert.equal(result.ok, true);
    assert.match(result.message, /終了を確認できませんでした/);
});
