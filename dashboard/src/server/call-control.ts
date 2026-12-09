import {
    isRespondableChannel,
    planResponse,
    REDIRECT_TARGET_PATTERN,
    RESPOND_CONTEXT,
    type ResponsePlan,
} from "../shared/call-control.ts";
import type { Call, HangupRequest, OriginateResponseBody, RespondRequest } from "../shared/types.ts";

import type { AmiClient } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import { ApiError } from "./api-error.ts";

// 応答・切断の後、チャネルの終了 (Hangup イベント) を待つ上限
const DEFAULT_HANGUP_WAIT_MS = 3_000;
// 同時に処理する操作の上限 (連打の防止)
const MAX_IN_FLIGHT = 5;
const MAX_FIELD_LENGTH = 256;

// 転送先 (302 の Contact) を渡すチャネル変数。ダイヤルプラン (func_incoming_respond) の transfer が参照する
const REDIRECT_TARGET_VARIABLE = "INCOMING_REDIRECT_TARGET";

// 暫定応答・応答・転送 → func_incoming_respond の拡張子 (AMI Redirect の遷移先)
const RESPOND_EXTENSIONS: Record<Exclude<ResponsePlan["kind"], "final">, string> = {
    ringing: "ringing",
    progress: "progress",
    answer: "answer",
    redirect: "transfer",
};

export type ParsedRespondRequest = { request: RespondRequest; plan: ResponsePlan };

function asString(value: unknown): string | undefined {
    return typeof value === "string" && value.length <= MAX_FIELD_LENGTH ? value : undefined;
}

function asRecord(body: unknown): Record<string, unknown> {
    if (typeof body !== "object" || body == null || Array.isArray(body)) {
        throw new ApiError("リクエストの形式が不正です", 400);
    }
    return body as Record<string, unknown>;
}

/**
 * 応答コードの依頼の形式を検査する (通話が実在するかは含まない)
 *
 * @throws {ApiError} 400: 項目の欠落・形式不正・送れない応答コード
 */
export function parseRespondRequest(body: unknown): ParsedRespondRequest {
    const record = asRecord(body);
    const channel = asString(record.channel);
    if (channel == null || channel === "") {
        throw new ApiError("チャネルが不正です", 400);
    }
    const result = planResponse(record.code);
    if (!result.ok) {
        throw new ApiError(result.reason, 400);
    }
    const code = record.code as number;
    if (result.plan.kind !== "redirect") {
        return { request: { channel, code }, plan: result.plan };
    }
    const target = asString(record.target);
    if (target == null || !REDIRECT_TARGET_PATTERN.test(target)) {
        throw new ApiError("302 の転送先は sip:user@host 形式で指定してください", 400);
    }
    return { request: { channel, code, target }, plan: result.plan };
}

/**
 * 切断の依頼の形式を検査する (通話が実在するかは含まない)
 *
 * @throws {ApiError} 400: 項目の欠落・形式不正
 */
export function parseHangupRequest(body: unknown): HangupRequest {
    const callId = asString(asRecord(body).callId);
    if (callId == null || callId === "") {
        throw new ApiError("通話が不正です", 400);
    }
    return { callId };
}

// CallController が AMI に求める最小の機能 (テストで差し替える)
export type CallControlAmi = Pick<AmiClient, "send" | "on" | "off" | "isConnected">;

/**
 * 指定チャネルの Hangup イベントを待つ
 * 操作を送る前に作り、結果を待つ側で wait() する (イベントが応答より先に届いても取りこぼさない)
 */
class HangupWatcher {
    private isEnded = false;
    private notify?: () => void;
    private timer?: NodeJS.Timeout;

    constructor(
        private readonly ami: CallControlAmi,
        private readonly channel: string,
    ) {
        ami.on("event", this.listener);
    }

    private readonly listener = (message: AmiMessage): void => {
        if (message.Event === "Hangup" && message.Channel === this.channel) {
            this.isEnded = true;
            this.notify?.();
        }
    };

    wait(timeoutMs: number): Promise<boolean> {
        if (this.isEnded) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            this.timer = setTimeout(() => {
                this.notify = undefined;
                resolve(false);
            }, timeoutMs);
            this.notify = () => {
                clearTimeout(this.timer);
                this.notify = undefined;
                resolve(true);
            };
        });
    }

    dispose(): void {
        clearTimeout(this.timer);
        this.ami.off("event", this.listener);
    }
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : "error";
}

// すでに消えたチャネルへの切断は、切断できたものとして扱う
function isGone(result: PromiseSettledResult<unknown>): boolean {
    return result.status === "rejected" && /no such channel/i.test(errorText(result.reason));
}

/**
 * 通話への操作 (着信への SIP 応答コード・切断) を検証し、AMI で実行する
 * ブラウザからはチャネル名と通話 ID だけを受け取り、現在の状態と完全一致するものだけを操作する
 */
export class CallController {
    private inFlight = 0;

    constructor(
        private readonly ami: CallControlAmi,
        // 現在の通話一覧
        private readonly listCalls: () => Call[],
        private readonly log: (message: string) => void = console.log,
        private readonly hangupWaitMs: number = DEFAULT_HANGUP_WAIT_MS,
    ) {}

    /**
     * 着信中のチャネルへ SIP 応答コードを返す
     *
     * @param body - ブラウザから受け取った JSON (未検証)
     * @throws {ApiError} 入力不正 (400)・着信中でない (404 / 409)・AMI 未接続 (503)・同時実行の上限 (429)・AMI の失敗 (502)
     */
    async respond(body: unknown): Promise<OriginateResponseBody> {
        const { request, plan } = parseRespondRequest(body);
        const channel = this.listCalls()
            .flatMap((call) => call.channels)
            .find((candidate) => candidate.channel === request.channel);
        if (channel == null) {
            throw new ApiError("チャネルが見つかりません (すでに終了した可能性があります)", 404);
        }
        if (!isRespondableChannel(channel)) {
            throw new ApiError(
                "着信中ではないため、応答コードを返せません (着信保留のダイヤルプランを経由した着信だけが対象です)",
                409,
            );
        }
        return this.guarded(async () => {
            this.log(`dashboard: respond channel=${request.channel} code=${request.code}`);
            return plan.kind === "final" ? this.sendFinal(request.channel, plan.code) : this.sendOther(request, plan);
        });
    }

    /**
     * 通話を切断する (通話を構成する全チャネルを切断する)
     *
     * @param body - ブラウザから受け取った JSON (未検証)
     * @throws {ApiError} 入力不正 (400)・通話なし (404)・AMI 未接続 (503)・同時実行の上限 (429)・AMI の失敗 (502)
     */
    async hangup(body: unknown): Promise<OriginateResponseBody> {
        const { callId } = parseHangupRequest(body);
        const call = this.listCalls().find((candidate) => candidate.id === callId);
        if (call == null) {
            throw new ApiError("通話が見つかりません (すでに終了した可能性があります)", 404);
        }
        return this.guarded(async () => {
            const names = call.channels.map((channel) => channel.channel);
            this.log(`dashboard: hangup call=${call.id} channels=${names.join(",")}`);
            const watchers = names.map((name) => new HangupWatcher(this.ami, name));
            try {
                const results = await Promise.allSettled(
                    names.map((name) => this.ami.send("Hangup", { Channel: name })),
                );
                const failures = results.filter((result) => result.status === "rejected" && !isGone(result));
                if (failures.length === results.length) {
                    const first = failures[0];
                    throw new ApiError(
                        `切断を実行できませんでした: ${first?.status === "rejected" ? errorText(first.reason) : "error"}`,
                        502,
                    );
                }
                const ended = await Promise.all(
                    watchers.map((watcher, index) =>
                        results[index] != null && isGone(results[index]) ? true : watcher.wait(this.hangupWaitMs),
                    ),
                );
                if (failures.length === 0 && ended.every(Boolean)) {
                    return { ok: true, message: "通話を切断しました" };
                }
                return {
                    ok: failures.length === 0,
                    message:
                        failures.length === 0
                            ? "切断を要求しましたが、終了を確認できませんでした。通話状況を確認してください"
                            : `一部のチャネルを切断できませんでした (${failures.length}/${results.length})。通話状況を確認してください`,
                };
            } finally {
                for (const watcher of watchers) {
                    watcher.dispose();
                }
            }
        });
    }

    // 4xx〜6xx: 最終応答を返し、着信を終了する (AMI PJSIPHangup。範囲外は Asterisk が 603 に置き換えるため、事前に検証済み)
    private async sendFinal(channel: string, code: number): Promise<OriginateResponseBody> {
        const watcher = new HangupWatcher(this.ami, channel);
        try {
            await this.sendAction("PJSIPHangup", { Channel: channel, Cause: String(code) });
            // PJSIPHangup は、対象が着信でなくても Success を返す。通話の終了で、実際に送れたかを確かめる
            if (await watcher.wait(this.hangupWaitMs)) {
                return { ok: true, message: `SIP ${code} を返して着信を終了しました` };
            }
            return {
                ok: false,
                message: `SIP ${code} の送信を要求しましたが、通話の終了を確認できませんでした (相手の ACK 待ちの可能性があります)。通話状況を確認してください`,
            };
        } finally {
            watcher.dispose();
        }
    }

    // 180 / 183 / 200 / 302: 応答待ちのダイヤルプラン (func_incoming_respond) へ移して実行する
    private async sendOther(
        request: RespondRequest,
        plan: Exclude<ResponsePlan, { kind: "final" }>,
    ): Promise<OriginateResponseBody> {
        const watcher = new HangupWatcher(this.ami, request.channel);
        try {
            if (plan.kind === "redirect" && request.target != null) {
                await this.sendAction("Setvar", {
                    Channel: request.channel,
                    Variable: REDIRECT_TARGET_VARIABLE,
                    Value: request.target,
                });
            }
            await this.sendAction("Redirect", {
                Channel: request.channel,
                Context: RESPOND_CONTEXT,
                Exten: RESPOND_EXTENSIONS[plan.kind],
                Priority: "1",
            });
            if (plan.kind === "redirect") {
                return (await watcher.wait(this.hangupWaitMs))
                    ? { ok: true, message: `SIP 302 を返して着信を終了しました (転送先 ${request.target})` }
                    : {
                          ok: false,
                          message:
                              "SIP 302 の送信を要求しましたが、通話の終了を確認できませんでした。通話状況を確認してください",
                      };
            }
            // 暫定応答・応答は通話が続くため、終了では確認できない。要求したことだけを伝える
            return { ok: true, message: `SIP ${request.code} の送信を要求しました。通話状況に反映されます` };
        } finally {
            watcher.dispose();
        }
    }

    private async sendAction(action: string, params: Record<string, string>): Promise<void> {
        try {
            await this.ami.send(action, params);
        } catch (error: unknown) {
            throw new ApiError(`${action} を実行できませんでした: ${errorText(error)}`, 502);
        }
    }

    // AMI 接続と同時実行数を確かめて実行する
    private async guarded(task: () => Promise<OriginateResponseBody>): Promise<OriginateResponseBody> {
        if (!this.ami.isConnected) {
            throw new ApiError("Asterisk (AMI) へ接続できていません", 503);
        }
        if (this.inFlight >= MAX_IN_FLIGHT) {
            throw new ApiError("処理中の操作が多すぎます。完了してから再実行してください", 429);
        }
        this.inFlight += 1;
        try {
            return await task();
        } finally {
            this.inFlight -= 1;
        }
    }
}
