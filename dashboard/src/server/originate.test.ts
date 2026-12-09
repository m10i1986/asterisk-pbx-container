import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { AmiResult } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import {
    buildOriginateParams,
    listMediaNames,
    type OriginateAmi,
    OriginateError,
    Originator,
    parseOriginateRequest,
} from "./originate.ts";

const MP3_REQUEST = { endpoint: "125401", function: "mp3", destination: "0312345678", media: "shine" };

test("parseOriginateRequest: 正しい MP3 / FAX / 外部通話の依頼を受け付ける", () => {
    assert.deepEqual(parseOriginateRequest(MP3_REQUEST), {
        endpoint: "125401",
        function: "mp3",
        destination: "0312345678",
        media: "shine",
    });
    assert.equal(parseOriginateRequest({ ...MP3_REQUEST, function: "fax", media: "fax_tx_ipa" }).function, "fax");
    // ファイル不要の機能では media を無視する
    assert.equal(parseOriginateRequest({ ...MP3_REQUEST, function: "external", media: "x;y" }).media, undefined);
    // 名前に @ と . を含むエンドポイント
    assert.equal(
        parseOriginateRequest({ ...MP3_REQUEST, endpoint: "b5000-2x@iptel.ctc.jp" }).endpoint,
        "b5000-2x@iptel.ctc.jp",
    );
});

test("parseOriginateRequest: 注入や想定外の値を拒否する", () => {
    const rejected: unknown[] = [
        null,
        [],
        "text",
        { ...MP3_REQUEST, destination: "" },
        { ...MP3_REQUEST, destination: "1" },
        { ...MP3_REQUEST, destination: "0312345678@evil" },
        { ...MP3_REQUEST, destination: "03,12" },
        { ...MP3_REQUEST, destination: "1".repeat(21) },
        { ...MP3_REQUEST, destination: 123 },
        { ...MP3_REQUEST, endpoint: "a/b" },
        { ...MP3_REQUEST, endpoint: "a&b" },
        { ...MP3_REQUEST, endpoint: "anonymous" },
        { ...MP3_REQUEST, function: "receive_fax" },
        { ...MP3_REQUEST, function: "func_mp3_ncs" },
        { ...MP3_REQUEST, media: undefined },
        { ...MP3_REQUEST, media: "../../etc/passwd" },
        { ...MP3_REQUEST, media: "a,b" },
        { ...MP3_REQUEST, media: "a b" },
        { ...MP3_REQUEST, media: "a;rm -rf /" },
        { ...MP3_REQUEST, media: "a$(id)" },
        { ...MP3_REQUEST, media: "a\r\nAction: Command" },
        { ...MP3_REQUEST, function: "fax", media: "x`id`" },
    ];
    for (const body of rejected) {
        assert.throws(() => parseOriginateRequest(body), OriginateError, JSON.stringify(body));
    }
});

test("buildOriginateParams: MP3 は ARG1 を渡し、Async とミリ秒のタイムアウトを指定する", () => {
    const params = buildOriginateParams({
        endpoint: "125401",
        function: "mp3",
        destination: "0312345678",
        media: "shine",
    });
    assert.deepEqual(params, {
        Channel: "PJSIP/0312345678@125401",
        Context: "func_mp3_ncs",
        Exten: "0312345678",
        Priority: "1",
        Timeout: "30000",
        Async: "true",
        Variable: "ARG1=shine",
    });
});

test("buildOriginateParams: FAX は exten=fax・発信者番号=エンドポイントで TIFF を渡す", () => {
    const params = buildOriginateParams({
        endpoint: "125401",
        function: "fax",
        destination: "0312345678",
        media: "fax_tx_ipa",
    });
    assert.equal(params.Context, "func_send_fax");
    assert.equal(params.Exten, "fax");
    assert.equal(params.CallerID, "125401");
    assert.equal(params.Channel, "PJSIP/0312345678@125401");
    assert.equal(params.Variable, "TIFF_FILENAME=fax_tx_ipa,FAX_DEBUG_FLAG=dsf");
});

test("buildOriginateParams: 外部通話は変数を付けない", () => {
    const params = buildOriginateParams({ endpoint: "125401", function: "external", destination: "123" });
    assert.equal(params.Context, "func_external_call");
    assert.equal("Variable" in params, false);
});

test("listMediaNames: 拡張子が合い、安全な名前のファイルだけを返す", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "dashboard-media-"));
    for (const name of ["b.mp3", "a.mp3", "bad name.mp3", "x;y.mp3", "日本語.mp3", "c.wav", "d.mp3.bak"]) {
        await writeFile(path.join(directory, name), "");
    }
    await mkdir(path.join(directory, "sub.mp3"));
    await symlink("/etc/passwd", path.join(directory, "link.mp3"));
    assert.deepEqual(await listMediaNames(directory, ".mp3"), ["a", "b"]);
    assert.deepEqual(await listMediaNames(path.join(directory, "missing"), ".mp3"), []);
});

type FakeAmi = EventEmitter & {
    isConnected: boolean;
    sent: Array<{ action: string; params: Record<string, string> }>;
    send: (action: string, params?: Record<string, string>) => Promise<AmiResult>;
};

// Originate の受付後に、指定した OriginateResponse を返す AMI
function createAmi(
    options: { response?: AmiMessage; replyBeforeQueued?: boolean; isConnected?: boolean } = {},
): FakeAmi {
    const fake = new EventEmitter() as FakeAmi;
    fake.isConnected = options.isConnected ?? true;
    fake.sent = [];
    fake.send = async (action, params = {}) => {
        fake.sent.push({ action, params });
        const event = { Event: "OriginateResponse", ActionID: "42", Response: "Success", ...options.response };
        if (options.response !== undefined || options.replyBeforeQueued === true) {
            if (options.replyBeforeQueued === true) {
                fake.emit("event", event);
            } else {
                setImmediate(() => fake.emit("event", event));
            }
        }
        return { response: { Response: "Success", ActionID: "42" }, events: [] };
    };
    return fake;
}

async function createOriginator(ami: FakeAmi): Promise<Originator> {
    const mp3Dir = await mkdtemp(path.join(tmpdir(), "dashboard-mp3-"));
    const faxDir = await mkdtemp(path.join(tmpdir(), "dashboard-fax-"));
    await writeFile(path.join(mp3Dir, "shine.mp3"), "");
    await writeFile(path.join(faxDir, "fax_tx_ipa.tiff"), "");
    return new Originator(
        ami as unknown as OriginateAmi,
        () => ["125401"],
        { mp3Dir, faxDir },
        () => undefined,
    );
}

test("Originator: 応答 (Success) を ok=true で返し、イベントの購読を解除する", async () => {
    const ami = createAmi({ response: { Response: "Success", Reason: "4" } });
    const originator = await createOriginator(ami);
    const result = await originator.originate(MP3_REQUEST);
    assert.equal(result.ok, true);
    assert.equal(ami.sent[0]?.action, "Originate");
    assert.equal(ami.listenerCount("event"), 0);
});

test("Originator: 受付より先に OriginateResponse が届いても取りこぼさない", async () => {
    const ami = createAmi({ response: { Response: "Success", Reason: "4" }, replyBeforeQueued: true });
    const originator = await createOriginator(ami);
    assert.equal((await originator.originate(MP3_REQUEST)).ok, true);
});

test("Originator: 失敗は理由つきで ok=false", async () => {
    const ami = createAmi({ response: { Response: "Failure", Reason: "5" } });
    const originator = await createOriginator(ami);
    const result = await originator.originate(MP3_REQUEST);
    assert.equal(result.ok, false);
    assert.match(result.message, /話中/);
});

test("Originator: 存在しないエンドポイント・ファイルは AMI を呼ばずに 400", async () => {
    const ami = createAmi({ response: { Response: "Success" } });
    const originator = await createOriginator(ami);
    await assert.rejects(originator.originate({ ...MP3_REQUEST, endpoint: "999999" }), { status: 400 });
    await assert.rejects(originator.originate({ ...MP3_REQUEST, media: "missing" }), { status: 400 });
    await assert.rejects(originator.originate({ ...MP3_REQUEST, function: "fax", media: "shine" }), { status: 400 });
    assert.equal(ami.sent.length, 0);
});

test("Originator: AMI 未接続は 503", async () => {
    const ami = createAmi({ isConnected: false });
    const originator = await createOriginator(ami);
    await assert.rejects(originator.originate(MP3_REQUEST), { status: 503 });
});

test("Originator: 同時実行が上限を超えたら 429 で拒否する", async () => {
    // OriginateResponse を返さない AMI (呼出中のまま)
    const ami = createAmi();
    const originator = await createOriginator(ami);
    const pending = [1, 2, 3].map(() => originator.originate(MP3_REQUEST).catch(() => undefined));
    // 3 件が in-flight になるまで待つ
    while (ami.sent.length < 3) {
        await new Promise((resolve) => setImmediate(resolve));
    }
    await assert.rejects(originator.originate(MP3_REQUEST), { status: 429 });
    // 後始末: 3 件へ応答を返して完了させる
    ami.emit("event", { Event: "OriginateResponse", ActionID: "42", Response: "Success", Reason: "4" });
    await Promise.all(pending);
});
