import type {
    DeleteFailure,
    DeleteFilesRequest,
    DeleteResponseBody,
    FaxQuality,
    FileKind,
    FileListing,
    UploadResponseBody,
} from "../../shared/file-manager.ts";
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

/**
 * mp3 / tmp のファイル一覧を取得する
 *
 * @throws {Error} 通信に失敗したとき
 */
export async function fetchFileListing(): Promise<FileListing> {
    const response = await fetch("/api/files", { cache: "no-store" });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as FileListing;
}

// サーバの応答 (ok / message を持つ JSON) を読む。解釈できなければ通信エラーとして扱う
async function readResult(response: Response): Promise<OriginateResponseBody & Record<string, unknown>> {
    try {
        const body = (await response.json()) as Record<string, unknown>;
        if (typeof body.message === "string") {
            return { ...body, ok: response.ok && body.ok === true, message: body.message };
        }
    } catch {
        // JSON でない応答は下の共通メッセージにする
    }
    return { ok: false, message: `サーバから想定外の応答がありました (HTTP ${response.status})` };
}

/**
 * ファイルをアップロードする (本文は生のバイト列)。tmp の PDF は quality の画質で TIFF へ変換される
 * 変換を伴う場合は数十秒かかることがある
 *
 * @param fileName - 保存名 (拡張子付き。拡張子は元のファイルのものを使う)
 */
export async function uploadFile(
    kind: FileKind,
    fileName: string,
    quality: FaxQuality | undefined,
    file: File,
): Promise<UploadResponseBody> {
    const search = new URLSearchParams({ kind, name: fileName });
    if (quality != null) {
        search.set("quality", quality);
    }
    try {
        const response = await fetch(`/api/files/upload?${search.toString()}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: file,
        });
        const body = await readResult(response);
        return {
            ok: body.ok,
            message: body.message,
            savedName: typeof body.savedName === "string" ? body.savedName : undefined,
        };
    } catch {
        return { ok: false, message: "サーバへ接続できませんでした" };
    }
}

/**
 * 複数のファイルを削除する (一部だけ失敗することがある)
 */
export async function deleteFiles(request: DeleteFilesRequest): Promise<DeleteResponseBody> {
    try {
        const response = await fetch("/api/files/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request),
        });
        const body = await readResult(response);
        return {
            ok: body.ok,
            message: body.message,
            deleted: Array.isArray(body.deleted) ? (body.deleted as string[]) : [],
            failed: Array.isArray(body.failed) ? (body.failed as DeleteFailure[]) : [],
        };
    } catch {
        return { ok: false, message: "サーバへ接続できませんでした", deleted: [], failed: [] };
    }
}
