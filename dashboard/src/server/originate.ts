import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";

import {
    type CallFunctionId,
    DESTINATION_PATTERN,
    ENDPOINT_NAME_PATTERN,
    findCallFunction,
    MEDIA_NAME_PATTERN,
    type MediaKind,
    NON_DIALABLE_ENDPOINTS,
} from "../shared/call-functions.ts";
import type { MediaFiles, OriginateRequest, OriginateResponseBody } from "../shared/types.ts";

import type { AmiClient } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import { ApiError } from "./api-error.ts";

// 呼出のタイムアウト (AMI の Timeout はミリ秒。ARI のように秒ではない)
const RING_TIMEOUT_MS = 30_000;
// OriginateResponse を待つ上限 (呼出タイムアウトに余裕を足す)
const RESPONSE_WAIT_MS = RING_TIMEOUT_MS + 10_000;
// 同時に処理する発信の上限 (連打・誤操作による大量発信の防止)
const MAX_IN_FLIGHT = 3;
// 一覧に載せるファイル数の上限
const MAX_MEDIA_FILES = 500;

// ダイヤルプラン (conf/extensions.conf) が拡張子を付けて参照するため、ここで拡張子を決める
const MEDIA_EXTENSIONS: Record<Exclude<MediaKind, "none">, string> = {
    mp3: ".mp3",
    tiff: ".tiff",
};

// 機能 ID → ダイヤルプラン。ブラウザからコンテキスト名を受け取らず、ここに無いものは実行できない
type FunctionPlan = {
    context: string;
    exten: (destination: string) => string;
    // 発信者番号へエンドポイント名を使う (send_fax.py の callerId 相当)
    usesEndpointAsCallerId: boolean;
    variables: (media: string | undefined) => Record<string, string>;
};

const FUNCTION_PLANS: Record<CallFunctionId, FunctionPlan> = {
    mp3: {
        context: "func_mp3_ncs",
        exten: (destination) => destination,
        usesEndpointAsCallerId: false,
        variables: (media) => ({ ARG1: media ?? "" }),
    },
    fax: {
        context: "func_send_fax",
        exten: () => "fax",
        usesEndpointAsCallerId: true,
        variables: (media) => ({ TIFF_FILENAME: media ?? "", FAX_DEBUG_FLAG: "dsf" }),
    },
    external: {
        context: "func_external_call",
        exten: (destination) => destination,
        usesEndpointAsCallerId: false,
        variables: () => ({}),
    },
};

// OriginateResponse の Reason (AST_CONTROL_* の値) → 表示文
const REASON_TEXT: Record<string, string> = {
    "0": "発信できませんでした",
    "1": "相手側で切断されました",
    "3": "呼び出しましたが応答がありませんでした",
    "4": "応答しました",
    "5": "話中でした",
    "8": "輻輳しました (経路なし)",
};

/**
 * 発信の入力が不正、または実行できない状態のとき
 * status がそのまま HTTP ステータスになる
 */
export class OriginateError extends ApiError {
    constructor(message: string, status: number) {
        super(message, status);
        this.name = "OriginateError";
    }
}

function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

/**
 * 発信依頼の形式を検査する (実在確認は含まない)
 *
 * @throws {OriginateError} 400: 項目の欠落・形式不正
 */
export function parseOriginateRequest(body: unknown): OriginateRequest {
    if (typeof body !== "object" || body == null || Array.isArray(body)) {
        throw new OriginateError("リクエストの形式が不正です", 400);
    }
    const record = body as Record<string, unknown>;

    const endpoint = asString(record.endpoint);
    if (endpoint == null || !ENDPOINT_NAME_PATTERN.test(endpoint) || NON_DIALABLE_ENDPOINTS.includes(endpoint)) {
        throw new OriginateError("エンドポイントが不正です", 400);
    }
    const definition = findCallFunction(asString(record.function) ?? "");
    if (definition == null) {
        throw new OriginateError("機能が不正です", 400);
    }
    const destination = asString(record.destination);
    if (destination == null || !DESTINATION_PATTERN.test(destination)) {
        throw new OriginateError("発信先は 2〜20 桁の数字で指定してください", 400);
    }
    if (definition.media === "none") {
        return { endpoint, function: definition.id, destination };
    }
    const media = asString(record.media);
    if (media == null || !MEDIA_NAME_PATTERN.test(media)) {
        throw new OriginateError("ファイルが不正です", 400);
    }
    return { endpoint, function: definition.id, destination, media };
}

/**
 * 検査済みの依頼を AMI Originate のパラメータへ変換する
 */
export function buildOriginateParams(request: OriginateRequest): Record<string, string> {
    const plan = FUNCTION_PLANS[request.function];
    const params: Record<string, string> = {
        Channel: `PJSIP/${request.destination}@${request.endpoint}`,
        Context: plan.context,
        Exten: plan.exten(request.destination),
        Priority: "1",
        Timeout: String(RING_TIMEOUT_MS),
        // 同期実行だと応答まで AMI が返らず、AMI クライアントのタイムアウトで失敗する
        Async: "true",
    };
    if (plan.usesEndpointAsCallerId) {
        params.CallerID = request.endpoint;
    }
    const variables = Object.entries(plan.variables(request.media)).map(([name, value]) => `${name}=${value}`);
    if (variables.length > 0) {
        // 複数の変数は 1 ヘッダにカンマ区切りで渡す (値にカンマが入らないことは検査済み)
        params.Variable = variables.join(",");
    }
    return params;
}

/**
 * ディレクトリ直下のファイルから、拡張子を除いた安全な名前の一覧を作る
 * 名前の形式を満たさないファイルは一覧に載せない (ダイヤルプランへ渡せないため)
 */
export async function listMediaNames(directory: string, extension: string): Promise<string[]> {
    let entries: Dirent[];
    try {
        entries = await readdir(directory, { withFileTypes: true });
    } catch {
        // ディレクトリが無い・読めないときは選択肢なし
        return [];
    }
    const names: string[] = [];
    for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(extension)) {
            continue;
        }
        const name = entry.name.slice(0, -extension.length);
        if (MEDIA_NAME_PATTERN.test(name)) {
            names.push(name);
        }
    }
    return names.sort((left, right) => left.localeCompare(right)).slice(0, MAX_MEDIA_FILES);
}

export type MediaDirectories = {
    mp3Dir: string;
    faxDir: string;
};

// Originator が AMI に求める最小の機能 (テストで差し替える)
export type OriginateAmi = Pick<AmiClient, "send" | "on" | "off" | "isConnected">;

/**
 * ダッシュボードからの発信を検証し、AMI Originate として実行する
 */
export class Originator {
    private inFlight = 0;

    constructor(
        private readonly ami: OriginateAmi,
        // 現在存在するエンドポイント名
        private readonly listEndpoints: () => string[],
        private readonly directories: MediaDirectories,
        private readonly log: (message: string) => void = console.log,
    ) {}

    async listMedia(): Promise<MediaFiles> {
        const [mp3, tiff] = await Promise.all([
            listMediaNames(this.directories.mp3Dir, MEDIA_EXTENSIONS.mp3),
            listMediaNames(this.directories.faxDir, MEDIA_EXTENSIONS.tiff),
        ]);
        return { mp3, tiff };
    }

    /**
     * 発信し、応答 (または失敗) まで待つ
     *
     * @param body - ブラウザから受け取った JSON (未検証)
     * @throws {OriginateError} 入力不正 (400)・AMI 未接続 (503)・同時実行の上限 (429)・応答待ちのタイムアウト (504)
     */
    async originate(body: unknown): Promise<OriginateResponseBody> {
        const request = parseOriginateRequest(body);
        if (!this.listEndpoints().includes(request.endpoint)) {
            throw new OriginateError("存在しないエンドポイントです", 400);
        }
        await this.assertMediaExists(request);
        if (!this.ami.isConnected) {
            throw new OriginateError("Asterisk (AMI) へ接続できていません", 503);
        }
        if (this.inFlight >= MAX_IN_FLIGHT) {
            throw new OriginateError("処理中の発信が多すぎます。完了してから再実行してください", 429);
        }

        this.inFlight += 1;
        this.log(
            `dashboard: originate ${request.function} endpoint=${request.endpoint} destination=${request.destination} media=${request.media ?? "-"}`,
        );
        try {
            const result = await this.sendAndWait(buildOriginateParams(request));
            const isSuccess = result.Response === "Success";
            const reason = result.Reason ?? "";
            const text = REASON_TEXT[reason] ?? "発信に失敗しました";
            this.log(`dashboard: originate result=${result.Response ?? "?"} reason=${reason}`);
            return isSuccess
                ? { ok: true, message: "応答しました。通話状況に表示されます" }
                : { ok: false, message: `${text} (Reason ${reason || "-"})` };
        } finally {
            this.inFlight -= 1;
        }
    }

    // ファイルは都度ディレクトリを読み直し、一覧に無い名前は受け付けない
    private async assertMediaExists(request: OriginateRequest): Promise<void> {
        const definition = findCallFunction(request.function);
        if (definition == null || definition.media === "none") {
            return;
        }
        const media = await this.listMedia();
        const names = definition.media === "mp3" ? media.mp3 : media.tiff;
        if (request.media == null || !names.includes(request.media)) {
            throw new OriginateError("指定されたファイルが見つかりません", 400);
        }
    }

    /**
     * Originate を送り、同じ ActionID の OriginateResponse が届くまで待つ
     * 応答が「受付」より先に届く場合に備え、送信前にイベントの購読を始める
     */
    private async sendAndWait(params: Record<string, string>): Promise<AmiMessage> {
        const responses: Map<string, AmiMessage> = new Map();
        let notify: (() => void) | undefined;
        const listener = (message: AmiMessage): void => {
            if (message.Event === "OriginateResponse" && message.ActionID != null) {
                responses.set(message.ActionID, message);
                notify?.();
            }
        };
        this.ami.on("event", listener);
        try {
            let queued: AmiMessage;
            try {
                queued = (await this.ami.send("Originate", params)).response;
            } catch (error: unknown) {
                throw new OriginateError(
                    `Originate を実行できませんでした: ${error instanceof Error ? error.message : "error"}`,
                    502,
                );
            }
            const actionId = queued.ActionID;
            if (actionId == null) {
                throw new OriginateError("Originate の応答を識別できませんでした", 502);
            }
            return await new Promise<AmiMessage>((resolve, reject) => {
                const timer = setTimeout(() => {
                    notify = undefined;
                    reject(new OriginateError("発信結果を取得できませんでした (タイムアウト)", 504));
                }, RESPONSE_WAIT_MS);
                const check = (): void => {
                    const found = responses.get(actionId);
                    if (found != null) {
                        clearTimeout(timer);
                        notify = undefined;
                        resolve(found);
                    }
                };
                notify = check;
                check();
            });
        } finally {
            this.ami.off("event", listener);
        }
    }
}
