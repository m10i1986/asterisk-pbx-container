// 通話の操作 (着信への応答コード・切断) の定義。サーバの検証とブラウザの入力補助で共有する
// 実際のダイヤルプラン名や AMI のアクションはサーバ側 (call-control.ts) だけが持つ

import type { CallChannel } from "./types.ts";

// ダイヤルプラン (conf/extensions.conf) の着信保留用コンテキスト。着信中の判定に使う
export const HOLD_CONTEXT = "func_incoming_hold";
// AMI Redirect の遷移先 (180 / 183 の後も、着信を保留したまま応答待ちを続ける)
export const RESPOND_CONTEXT = "func_incoming_respond";

export const RESPONSE_CODE_MIN = 100;
export const RESPONSE_CODE_MAX = 699;

// 転送先 (302 の Contact): SIP URI のみ。ダイヤルプランの Transfer() へ渡るため、記号は最小限にする
export const REDIRECT_TARGET_PATTERN = /^sips?:(?:[A-Za-z0-9._+-]{1,64}@)?[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?$/;

// 画面の入力候補 (よく使う応答コード)
export const COMMON_RESPONSE_CODES: readonly number[] = [
    180, 183, 200, 302, 400, 403, 404, 408, 480, 486, 487, 488, 500, 503, 603,
];

// 応答の送り方
// final: 4xx〜6xx の最終応答 (通話は終了する)
// ringing / progress: 暫定応答 (180 / 183)。着信は保留のまま、続けて別の応答を返せる
// answer: 200 (応答して通話状態にする)
// redirect: 302 (転送先を Contact に入れて終了する)
export type ResponsePlan =
    | { kind: "final"; code: number }
    | { kind: "ringing" }
    | { kind: "progress" }
    | { kind: "answer" }
    | { kind: "redirect" };

export type ResponsePlanResult = { ok: true; plan: ResponsePlan } | { ok: false; reason: string };

/**
 * 応答コードを、Asterisk が送れる応答の種類へ対応づける
 * 4xx〜6xx 以外は送れるコードが限られるため、送れない理由を返す
 */
export function planResponse(code: unknown): ResponsePlanResult {
    if (typeof code !== "number" || !Number.isInteger(code) || code < RESPONSE_CODE_MIN || code > RESPONSE_CODE_MAX) {
        return {
            ok: false,
            reason: `応答コードは ${RESPONSE_CODE_MIN}〜${RESPONSE_CODE_MAX} の整数で指定してください`,
        };
    }
    if (code >= 400) {
        return { ok: true, plan: { kind: "final", code } };
    }
    switch (code) {
        case 180:
            return { ok: true, plan: { kind: "ringing" } };
        case 183:
            return { ok: true, plan: { kind: "progress" } };
        case 200:
            return { ok: true, plan: { kind: "answer" } };
        case 302:
            return { ok: true, plan: { kind: "redirect" } };
    }
    if (code === 100) {
        return { ok: false, reason: "100 (Trying) は Asterisk が自動で返すため、送れません" };
    }
    if (code < 200) {
        return { ok: false, reason: "1xx は 180 (呼出中) と 183 (進行中) だけ送れます" };
    }
    if (code < 300) {
        return { ok: false, reason: "2xx は 200 (応答) だけ送れます" };
    }
    return { ok: false, reason: "3xx は 302 (転送) だけ送れます" };
}

// 着信中のチャネル: 応答待ちの保留コンテキストにあり、まだ応答していない PJSIP チャネル
// (発信側のチャネルや、応答済みの通話には応答コードを返せない)
export function isRespondableChannel(channel: Pick<CallChannel, "channel" | "state" | "context">): boolean {
    return (
        channel.channel.startsWith("PJSIP/") &&
        (channel.context === HOLD_CONTEXT || channel.context === RESPOND_CONTEXT) &&
        (channel.state === "Ring" || channel.state === "Ringing")
    );
}
