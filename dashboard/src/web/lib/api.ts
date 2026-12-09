import type { MediaFiles, OriginateRequest, OriginateResponseBody } from "../../shared/types.ts";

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

/**
 * 発信を依頼する (応答または失敗が確定するまで最大 40 秒ほど待つ)
 * 通信エラーも ok=false の結果として返す
 */
export async function requestOriginate(request: OriginateRequest): Promise<OriginateResponseBody> {
    try {
        const response = await fetch("/api/originate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request),
        });
        return await readBody(response);
    } catch {
        return { ok: false, message: "サーバへ接続できませんでした" };
    }
}
