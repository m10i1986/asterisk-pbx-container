import assert from "node:assert/strict";
import { test } from "node:test";

import { AmiParser, parseBlock, serializeAction } from "./ami-parser.ts";

test("バナーを読み飛ばし、空行区切りでメッセージを返す", () => {
    const parser = new AmiParser();
    const messages = parser.push("Asterisk Call Manager/11.0.0\r\nResponse: Success\r\nActionID: 1\r\n\r\n");
    assert.deepEqual(messages, [{ Response: "Success", ActionID: "1" }]);
});

test("チャンクが途中で切れても結合して解釈する", () => {
    const parser = new AmiParser();
    assert.deepEqual(parser.push("Asterisk Call Manager/11.0.0\r\nEvent: Hang"), []);
    assert.deepEqual(parser.push("up\r\nChannel: PJSIP/1\r\n\r\nEvent: Next\r\n"), [
        { Event: "Hangup", Channel: "PJSIP/1" },
    ]);
    assert.deepEqual(parser.push("\r\n"), [{ Event: "Next" }]);
});

test("値にコロンを含む行は最初のコロンで分割する", () => {
    assert.deepEqual(parseBlock("Uri: sip:100@example.com:5060\r\nEmpty: "), {
        Uri: "sip:100@example.com:5060",
        Empty: "",
    });
});

test("上限を超えるバッファは例外にする", () => {
    const parser = new AmiParser();
    assert.throws(() => parser.push("x".repeat(1024 * 1024 + 1)), /too large/);
});

test("アクションの値に改行があればコマンド注入として拒否する", () => {
    assert.equal(serializeAction({ Action: "Ping" }), "Action: Ping\r\n\r\n");
    assert.throws(() => serializeAction({ Action: "Ping\r\nAction: Logoff" }), /Invalid AMI field/);
    assert.throws(() => serializeAction({ "Bad:Key": "x" }), /Invalid AMI field/);
});
