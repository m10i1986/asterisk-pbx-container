import assert from "node:assert/strict";
import { test } from "node:test";

import { loadConfig } from "./config.ts";

const BASE = { AMI_SECRET: "secret" };

test("既定は 127.0.0.1 のみで待ち受け、localhost 系の Host だけ許可する", () => {
    const config = loadConfig({ ...BASE });
    assert.deepEqual(config.bind, ["127.0.0.1"]);
    assert.deepEqual(config.allowedHosts, ["localhost:8181", "127.0.0.1:8181", "[::1]:8181"]);
});

test("DASHBOARD_BIND に IPv4 を指定すると、その Host も許可する", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_BIND: "192.168.1.10", DASHBOARD_PORT: "8282" });
    assert.deepEqual(config.bind, ["127.0.0.1", "192.168.1.10"]);
    assert.ok(config.allowedHosts.includes("192.168.1.10:8282"));
    assert.ok(config.allowedHosts.includes("localhost:8282"));
});

test("DASHBOARD_BIND=0.0.0.0 は Host に加えず、DASHBOARD_ALLOWED_HOSTS で明示した値だけ許可する", () => {
    const config = loadConfig({
        ...BASE,
        DASHBOARD_BIND: "0.0.0.0",
        DASHBOARD_ALLOWED_HOSTS: "pbx.example.com, 10.0.0.5,PBX",
    });
    assert.deepEqual(config.bind, ["0.0.0.0"]);
    assert.ok(!config.allowedHosts.includes("0.0.0.0:8181"));
    assert.ok(config.allowedHosts.includes("pbx.example.com:8181"));
    assert.ok(config.allowedHosts.includes("10.0.0.5:8181"));
    assert.ok(config.allowedHosts.includes("pbx:8181"));
});

test("DASHBOARD_BIND にホスト名を指定できる", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_BIND: "Pbx.Example.com" });
    assert.deepEqual(config.bind, ["127.0.0.1", "pbx.example.com"]);
    assert.ok(config.allowedHosts.includes("pbx.example.com:8181"));
});

test("80 番ポートでは、ポート無しの Host も許可する", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_BIND: "10.0.0.5", DASHBOARD_PORT: "80" });
    assert.ok(config.allowedHosts.includes("10.0.0.5"));
    assert.ok(config.allowedHosts.includes("10.0.0.5:80"));
});

test("不正な待受アドレス・許可 Host は起動時に拒否する", () => {
    for (const value of [
        "999.1.1.1",
        "http://example.com",
        "example.com:80",
        "::1",
        "a b",
        "-bad.example",
        "a_b",
        "1.2.3",
    ]) {
        assert.throws(() => loadConfig({ ...BASE, DASHBOARD_BIND: value }), /DASHBOARD_BIND/, value);
    }
    assert.throws(
        () => loadConfig({ ...BASE, DASHBOARD_ALLOWED_HOSTS: "ok.example,bad host" }),
        /DASHBOARD_ALLOWED_HOSTS/,
    );
});

test("空の DASHBOARD_ALLOWED_HOSTS は追加なしとして扱う", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_ALLOWED_HOSTS: "" });
    assert.equal(config.allowedHosts.length, 3);
});

test("DASHBOARD_BIND は複数指定でき、127.0.0.1 は常に待受へ含まれる (重複は除く)", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_BIND: "192.168.1.10, 10.0.0.5,192.168.1.10" });
    assert.deepEqual(config.bind, ["127.0.0.1", "192.168.1.10", "10.0.0.5"]);
    assert.ok(config.allowedHosts.includes("10.0.0.5:8181"));
});

test("DASHBOARD_BIND に 0.0.0.0 を含むときは、それ単独で待ち受ける", () => {
    const config = loadConfig({ ...BASE, DASHBOARD_BIND: "192.168.1.10,0.0.0.0" });
    assert.deepEqual(config.bind, ["0.0.0.0"]);
});
