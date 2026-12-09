import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import type { AmiClient, AmiResult } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import { Collector, groupCalls, parseDuration, toContact, toRegistration } from "./collector.ts";

test("parseDuration は HH:MM:SS を秒へ変換し、不正値は 0 にする", () => {
    assert.equal(parseDuration("01:02:03"), 3723);
    assert.equal(parseDuration(undefined), 0);
    assert.equal(parseDuration("abc"), 0);
});

test("toRegistration は許可した項目だけを返す (パスワード等を含めない)", () => {
    const registration = toRegistration({
        ObjectName: "125401",
        ServerUri: "sip:example.com",
        Status: "Registered",
        NextReg: "0",
        Password: "secret-value",
        OutboundAuth: "125401",
    });
    assert.deepEqual(registration, {
        name: "125401",
        serverUri: "sip:example.com",
        status: "Registered",
    });
    assert.ok(!JSON.stringify(registration).includes("secret-value"));
});

test("toContact は往復遅延をミリ秒へ変換する", () => {
    const contact = toContact({
        EndpointName: "100",
        Uri: "sip:100@10.0.0.1",
        Status: "Reachable",
        RoundtripUsec: "12345",
    });
    assert.equal(contact.roundTripMs, 12);
    assert.equal(contact.endpoint, "100");
});

test("groupCalls は Linkedid ごとにチャネルをまとめ、長い通話を先頭にする", () => {
    const calls = groupCalls([
        {
            Channel: "PJSIP/a-1",
            Linkedid: "L1",
            Duration: "00:00:05",
            CallerIDNum: "<unknown>",
            Context: "func_incoming_hold",
        },
        { Channel: "PJSIP/b-2", Linkedid: "L1", Duration: "00:00:04" },
        { Channel: "PJSIP/c-3", Linkedid: "L2", Duration: "00:01:00" },
    ]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.id, "L2");
    assert.equal(calls[1]?.channels.length, 2);
    assert.equal(calls[1]?.durationSec, 5);
    assert.equal(calls[1]?.channels[0]?.callerIdNumber, "");
    assert.equal(calls[1]?.channels[0]?.context, "func_incoming_hold");
});

type FakeAmi = EventEmitter & { isConnected: boolean; send: (action: string) => Promise<AmiResult> };

function createFakeAmi(responses: Record<string, AmiMessage[] | Error>): FakeAmi {
    const fake = new EventEmitter() as FakeAmi;
    fake.isConnected = true;
    fake.send = async (action: string): Promise<AmiResult> => {
        const response = responses[action] ?? [];
        if (response instanceof Error) {
            throw response;
        }
        return { response: { AsteriskVersion: "22.0.0", CoreCurrentCalls: "1" }, events: response };
    };
    return fake;
}

test("Collector は AuthDetail を除外し、該当なしの Error を空配列として扱う", async () => {
    const fake = createFakeAmi({
        PJSIPShowRegistrationsOutbound: [
            { Event: "OutboundRegistrationDetail", ObjectName: "100", Status: "Registered" },
            { Event: "AuthDetail", ObjectName: "100", Password: "secret-value" },
        ],
        PJSIPShowContacts: new Error("No Contacts found"),
    });
    const collector = new Collector(fake as unknown as AmiClient, async () => new Map([["100", 1575]]));
    const changed = new Promise<void>((resolve) => collector.once("change", resolve));
    fake.emit("event", { Event: "FullyBooted", Uptime: "60" });
    fake.emit("connected");
    await changed;

    const state = collector.getState();
    assert.equal(state.registrations.length, 1);
    assert.equal(state.registrations[0]?.name, "100");
    // 次回更新までの秒数は CLI 由来の値を使う (AMI の NextReg は常に 0)
    assert.equal(state.registrations[0]?.nextRegistrationSec, 1575);
    assert.deepEqual(state.contacts, []);
    assert.equal(state.lastError, undefined);
    assert.ok(!JSON.stringify(state).includes("secret-value"));
    // 起動時刻は FullyBooted の Uptime から求める
    const startedAtMs = state.core.startedAtMs;
    assert.ok(startedAtMs != null && Math.abs(Date.now() - startedAtMs - 60_000) < 5_000);
    collector.stop();
});
