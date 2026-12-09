import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRegistrationExpiries } from "./cli-registrations.ts";

// 実機 (Asterisk 22) の出力
const SAMPLE = `
 <Registration/ServerURI..............................>  <Auth....................>  <Status.......>
==========================================================================================

 125401/sip:b5000-mobile01.iptel.ctc.jp                  125401                      Registered        (exp. 1575s)
 125402/sip:b5000-mobile01.iptel.ctc.jp                  125402                      Rejected
 125403/sip:example.com                                  125403                      Unregistered

Objects found: 3
`;

test("登録済みの行だけから、登録名ごとの残り秒数を取り出す", () => {
    assert.deepEqual([...parseRegistrationExpiries(SAMPLE)], [["125401", 1575]]);
});

test("該当行が無い出力は空の Map になる", () => {
    assert.equal(parseRegistrationExpiries("Objects found: 0\n").size, 0);
    assert.equal(parseRegistrationExpiries("").size, 0);
});
