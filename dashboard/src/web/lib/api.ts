import type {
    HangupRequest,
    MediaFiles,
    OriginateRequest,
    OriginateResponseBody,
    RespondRequest,
} from "../../shared/types.ts";

// サーバが返す ok / message 形式の本文を取り出す。解釈できなければ通信エラーとして扱う
async function readBody(response: Response): Promise<OriginateResponseBody> {
    try {
        const body = (await response.json()) as Partial<OriginateResponseBody>;
        if (typeof body.message === "string") {
            return { ok: response.ok && body.ok === true, message: body.message };
        }
    } catch {
        // JSON でない応答は下の共通メッセージにする
    }
    return { ok: false, message: `サーバから想定外の応答がありました (HTTP ${response.status})` };
}

/**
 * 選択できる MP3 / TIFF ファイルを取得する
 *
 * @throws {Error} 通信に失敗したとき
 */
export async function fetchMediaFiles(): Promise<MediaFiles> {
    const response = await fetch("/api/media", { cache: "no-store" });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as MediaFiles;
}

// JSON を POST し、結果を ok / message で返す。通信エラーも ok=false の結果として返す
async function postJson(url: string, body: unknown): Promise<OriginateResponseBody> {
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        return await readBody(response);
    } catch {
        return { ok: false, message: "サーバへ接続できませんでした" };
    }
}

/**
 * 発信を依頼する (応答または失敗が確定するまで最大 40 秒ほど待つ)
 */
export function requestOriginate(request: OriginateRequest): Promise<OriginateResponseBody> {
    return postJson("/api/originate", request);
}

/**
 * 着信中のチャネルへ SIP 応答コードを返す依頼 (通話の終了を確認するまで数秒待つ)
 */
export function requestRespond(request: RespondRequest): Promise<OriginateResponseBody> {
    return postJson("/api/calls/respond", request);
}

/**
 * 通話の切断を依頼する
 */
export function requestHangup(request: HangupRequest): Promise<OriginateResponseBody> {
    return postJson("/api/calls/hangup", request);
}
