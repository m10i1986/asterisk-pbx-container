import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, open, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { MEDIA_NAME_PATTERN } from "../shared/call-functions.ts";
import {
    DEFAULT_FAX_QUALITY,
    type DeleteFailure,
    type DeleteResponseBody,
    FAX_QUALITIES,
    type FaxQuality,
    type FileKind,
    type FileListing,
    isFaxQuality,
    isFileKind,
    LISTED_EXTENSIONS,
    MAX_DELETE_FILES,
    MAX_UPLOAD_BYTES,
    type ManagedFile,
    planUpload,
    splitFileName,
    type UploadPlan,
    type UploadResponseBody,
} from "../shared/file-manager.ts";

import { ApiError } from "./api-error.ts";

// 一覧に載せるファイル数の上限
const MAX_LISTED_FILES = 1000;
// 同時に受け付けるアップロードの上限 (低スペック機でディスクと CPU を占有しないため)
const MAX_UPLOADS = 3;
// PDF → TIFF 変換 (ghostscript) の制限
const CONVERT_TIMEOUT_MS = 120_000;
const CONVERT_MAX_OUTPUT_BYTES = 1024 * 1024;
// 先頭バイトの検査に読む長さ (PDF は先頭 1024 バイト以内に %PDF- があればよい)
const SIGNATURE_BYTES = 1024;
const MAX_NAME_LENGTH = 255;

/**
 * PDF を FAX 用の TIFF (G4) へ変換する。出力先は上書きされる
 * テストで差し替えられるよう、Originator と同様に注入する
 */
export type PdfConverter = (inputPath: string, outputPath: string, quality: FaxQuality) => Promise<void>;

/**
 * ghostscript で PDF を TIFF (G4) へ変換する (workspace/orgpdf/pdf2tiff_*.sh と同じ引数)
 *
 * @throws {ApiError} 500: gs が無い / 504: タイムアウト / 422: 変換に失敗
 */
export const convertWithGhostscript: PdfConverter = (inputPath, outputPath, quality) => {
    const resolution = FAX_QUALITIES.find((candidate) => candidate.id === quality)?.resolution;
    if (resolution == null) {
        return Promise.reject(new ApiError("画質が不正です", 400));
    }
    // シェルを通さず引数配列で渡す。-dSAFER で PDF 内からのファイル操作を禁止する
    const args = [
        "-dSAFER",
        "-dNOPAUSE",
        "-dBATCH",
        "-dQUIET",
        "-sDEVICE=tiffg4",
        `-r${resolution}`,
        "-dPDFFitPage",
        `-sOutputFile=${outputPath}`,
        inputPath,
    ];
    return new Promise((resolve, reject) => {
        execFile(
            "gs",
            args,
            { timeout: CONVERT_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: CONVERT_MAX_OUTPUT_BYTES },
            (error, _stdout, stderr) => {
                if (error == null) {
                    resolve();
                    return;
                }
                if (errorCode(error) === "ENOENT") {
                    reject(
                        new ApiError(
                            "ghostscript (gs) が見つかりません。イメージに含まれているか確認してください",
                            500,
                        ),
                    );
                    return;
                }
                if (error.killed) {
                    reject(new ApiError("PDF の変換がタイムアウトしました", 504));
                    return;
                }
                console.error("dashboard: gs failed", String(stderr).slice(0, 300));
                reject(
                    new ApiError(
                        "PDF を TIFF へ変換できませんでした (PDF が壊れている、または保護されている可能性があります)",
                        422,
                    ),
                );
            },
        );
    });
};

function errorCode(error: unknown): string | undefined {
    return typeof error === "object" && error != null && "code" in error ? String(error.code) : undefined;
}

type SignatureType = "mp3" | "pdf" | "tiff";

/**
 * 先頭バイトがファイル形式と合っているか (拡張子の偽装を防ぐ)
 */
export function hasSignature(head: Buffer, type: SignatureType): boolean {
    switch (type) {
        case "pdf":
            return head.subarray(0, SIGNATURE_BYTES).includes("%PDF-");
        case "tiff":
            // II*\0 (リトルエンディアン) / MM\0* (ビッグエンディアン)
            return (
                head.length >= 4 &&
                ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00) ||
                    (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a))
            );
        case "mp3":
            // ID3 タグ、または MPEG フレーム同期 (11 ビットの 1)
            return (
                head.subarray(0, 3).toString("latin1") === "ID3" ||
                (head.length >= 2 && head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)
            );
    }
}

async function readHead(filePath: string): Promise<Buffer> {
    const handle = await open(filePath, "r");
    try {
        const buffer = Buffer.alloc(SIGNATURE_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, SIGNATURE_BYTES, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

async function exists(filePath: string): Promise<boolean> {
    try {
        await lstat(filePath);
        return true;
    } catch {
        return false;
    }
}

// ファイルの大きさ (無い・読めないときは 0)
async function sizeOf(filePath: string): Promise<number> {
    try {
        return (await stat(filePath)).size;
    } catch {
        return 0;
    }
}

async function removeQuietly(filePath: string): Promise<void> {
    try {
        await unlink(filePath);
    } catch {
        // 既に無い・消せないときは何もしない
    }
}

/**
 * 同名のファイルを上書きせずに配置する (確認から配置までの競合でも消さない)
 * ハードリンク (原子的) を使い、使えないファイルシステムでは排他コピーにする
 *
 * @throws {ApiError} 409: 同名のファイルがある
 */
async function placeWithoutOverwrite(source: string, destination: string): Promise<void> {
    const conflict = new ApiError("同名のファイルが既にあります。保存名を変えてください", 409);
    try {
        await link(source, destination);
        return;
    } catch (error: unknown) {
        if (errorCode(error) === "EEXIST") {
            throw conflict;
        }
    }
    try {
        await copyFile(source, destination, constants.COPYFILE_EXCL);
    } catch (error: unknown) {
        if (errorCode(error) === "EEXIST") {
            throw conflict;
        }
        // 途中まで書いた内容を残さない (排他で作成できたときだけここへ来る)
        await removeQuietly(destination);
        throw error;
    }
}

/**
 * ディレクトリ直下の管理対象ファイルを列挙する
 * 通常のファイルだけを対象にし (シンボリックリンクは除く)、拡張子と名前の形式を満たすものに限る
 */
export async function listManagedFiles(directory: string, kind: FileKind): Promise<ManagedFile[]> {
    let names: string[];
    try {
        const entries = await readdir(directory, { withFileTypes: true });
        names = entries
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .filter((name) => {
                const { base, extension } = splitFileName(name);
                return LISTED_EXTENSIONS[kind].includes(extension) && MEDIA_NAME_PATTERN.test(base);
            });
    } catch {
        // ディレクトリが無い・読めないときは空にする
        return [];
    }
    names.sort((left, right) => left.localeCompare(right));
    const files = await Promise.all(
        names.slice(0, MAX_LISTED_FILES).map(async (name): Promise<ManagedFile | undefined> => {
            try {
                const info = await stat(path.join(directory, name));
                return { name, sizeBytes: info.size, modifiedAtMs: info.mtimeMs };
            } catch {
                // 一覧の取得中に消えたファイルは載せない
                return undefined;
            }
        }),
    );
    return files.filter((file): file is ManagedFile => file != null);
}

export type FileDirectories = {
    mp3Dir: string;
    tmpDir: string;
};

// ブラウザから受け取ったクエリ (未検証)
export type UploadQuery = {
    kind: string | null;
    name: string | null;
    quality: string | null;
};

/**
 * ダッシュボードからのファイルのアップロード・一覧・削除
 */
export class FileManager {
    private uploading = 0;
    private isConverting = false;

    constructor(
        private readonly directories: FileDirectories,
        private readonly convert: PdfConverter = convertWithGhostscript,
        private readonly log: (message: string) => void = console.log,
    ) {}

    private directoryOf(kind: FileKind): string {
        return kind === "mp3" ? this.directories.mp3Dir : this.directories.tmpDir;
    }

    async list(): Promise<FileListing> {
        const [mp3, tmp] = await Promise.all([
            listManagedFiles(this.directories.mp3Dir, "mp3"),
            listManagedFiles(this.directories.tmpDir, "tmp"),
        ]);
        return { mp3, tmp };
    }

    /**
     * 本文を保存する。PDF は TIFF へ変換し、元の PDF は残さない
     * 本文は保存先と同じディレクトリの一時ファイルへ書き、検査してから所定の名前で配置する
     *
     * @param contentLength - リクエストの Content-Length (本文の大きさ。無ければ受け付けない)
     * @throws {ApiError} 400: 入力・形式の不正 / 409: 同名 / 411・413: 長さ / 422: 変換失敗 / 429: 同時実行の上限
     */
    async upload(query: UploadQuery, contentLength: number | undefined, body: Readable): Promise<UploadResponseBody> {
        const kind = query.kind;
        if (!isFileKind(kind)) {
            throw new ApiError("保存先が不正です", 400);
        }
        const plan = this.parseName(kind, query.name);
        const quality = this.parseQuality(plan, query.quality);

        if (contentLength == null) {
            throw new ApiError("Content-Length が必要です", 411);
        }
        if (contentLength === 0) {
            throw new ApiError("空のファイルはアップロードできません", 400);
        }
        const limit = MAX_UPLOAD_BYTES[kind];
        if (contentLength > limit) {
            throw new ApiError(`ファイルが大きすぎます (上限 ${Math.floor(limit / 1024 / 1024)} MiB)`, 413);
        }

        const directory = this.directoryOf(kind);
        const destination = path.join(directory, plan.savedName);
        if (await exists(destination)) {
            throw new ApiError("同名のファイルが既にあります。保存名を変えてください", 409);
        }
        if (this.uploading >= MAX_UPLOADS || (plan.isConversion && this.isConverting)) {
            throw new ApiError("処理中のアップロードまたは変換があります。完了してから再実行してください", 429);
        }

        // 一時ファイルは拡張子を .part にして、一覧や発信の選択肢に出ないようにする
        const suffix = randomBytes(8).toString("hex");
        const uploadPath = path.join(directory, `.upload-${suffix}.part`);
        const convertedPath = path.join(directory, `.convert-${suffix}.part`);
        this.uploading += 1;
        if (plan.isConversion) {
            this.isConverting = true;
        }
        try {
            // 本文を読む前に開く。開けない (権限・読み取り専用) とき、pipeline 経由だと接続ごと切れてしまい、
            // 利用者に理由を返せない
            const handle = await open(uploadPath, "wx", 0o644);
            await pipeline(body, handle.createWriteStream());
            if ((await stat(uploadPath)).size !== contentLength) {
                throw new ApiError("アップロードが途中で終了しました。もう一度お試しください", 400);
            }
            const type: SignatureType = kind === "mp3" ? "mp3" : plan.isConversion ? "pdf" : "tiff";
            if (!hasSignature(await readHead(uploadPath), type)) {
                throw new ApiError(
                    `ファイルの内容が ${type.toUpperCase()} ではありません (拡張子と中身が一致しません)`,
                    400,
                );
            }
            if (plan.isConversion) {
                await this.convert(uploadPath, convertedPath, quality);
                // 壊れた PDF では、gs が出力を作らないまま正常終了することがある
                if ((await sizeOf(convertedPath)) === 0) {
                    throw new ApiError(
                        "PDF を TIFF へ変換できませんでした (PDF が壊れている、または保護されている可能性があります)",
                        422,
                    );
                }
                await placeWithoutOverwrite(convertedPath, destination);
            } else {
                await placeWithoutOverwrite(uploadPath, destination);
            }
        } catch (error: unknown) {
            throw this.toApiError(error);
        } finally {
            this.uploading -= 1;
            if (plan.isConversion) {
                this.isConverting = false;
            }
            await Promise.all([removeQuietly(uploadPath), removeQuietly(convertedPath)]);
        }

        this.log(
            `dashboard: upload kind=${kind} name=${plan.savedName} bytes=${contentLength}${plan.isConversion ? ` converted quality=${quality}` : ""}`,
        );
        return {
            ok: true,
            message: plan.isConversion
                ? `${plan.savedName} へ変換して保存しました (画質: ${quality})`
                : `${plan.savedName} を保存しました`,
            savedName: plan.savedName,
        };
    }

    private parseName(kind: FileKind, name: string | null): UploadPlan {
        if (name == null || name === "" || name.length > MAX_NAME_LENGTH) {
            throw new ApiError("ファイル名が不正です", 400);
        }
        const plan = planUpload(kind, name);
        if ("error" in plan) {
            throw new ApiError(plan.error, 400);
        }
        return plan;
    }

    private parseQuality(plan: UploadPlan, quality: string | null): FaxQuality {
        if (!plan.isConversion || quality == null || quality === "") {
            return DEFAULT_FAX_QUALITY;
        }
        if (!isFaxQuality(quality)) {
            throw new ApiError("画質が不正です", 400);
        }
        return quality;
    }

    // ファイル操作の失敗を、利用者に伝えられる形へ変換する
    private toApiError(error: unknown): unknown {
        if (error instanceof ApiError) {
            return error;
        }
        switch (errorCode(error)) {
            case "ENOSPC":
                return new ApiError("保存先の空き容量が不足しています", 507);
            case "EACCES":
            case "EPERM":
            case "EROFS":
                return new ApiError(
                    "保存先へ書き込めません (権限、または読み取り専用のマウントを確認してください)",
                    500,
                );
            case "ECONNRESET":
            case "ERR_STREAM_PREMATURE_CLOSE":
                return new ApiError("アップロードが途中で切断されました", 400);
            default:
                return error;
        }
    }

    /**
     * 複数のファイルを削除する。一部が失敗しても残りは続行し、結果を件ごとに返す
     * 名前は現在のディレクトリの一覧と完全一致するものだけを受け付ける (パスとして解釈しない)
     *
     * @param body - ブラウザから受け取った JSON (未検証)
     * @throws {ApiError} 400: 入力の不正
     */
    async delete(body: unknown): Promise<DeleteResponseBody> {
        if (typeof body !== "object" || body == null || Array.isArray(body)) {
            throw new ApiError("リクエストの形式が不正です", 400);
        }
        const record = body as Record<string, unknown>;
        const kind = record.kind;
        if (!isFileKind(kind)) {
            throw new ApiError("対象の種類が不正です", 400);
        }
        const names = record.names;
        if (!Array.isArray(names) || names.length === 0) {
            throw new ApiError("削除するファイルを選択してください", 400);
        }
        if (names.length > MAX_DELETE_FILES) {
            throw new ApiError(`一度に削除できるのは ${MAX_DELETE_FILES} 件までです`, 400);
        }
        if (!names.every((name): name is string => typeof name === "string" && name.length <= MAX_NAME_LENGTH)) {
            throw new ApiError("ファイル名が不正です", 400);
        }

        const directory = this.directoryOf(kind);
        const listed = new Set((await listManagedFiles(directory, kind)).map((file) => file.name));
        const deleted: string[] = [];
        const failed: DeleteFailure[] = [];
        for (const name of new Set(names)) {
            if (!listed.has(name)) {
                failed.push({ name, reason: "ファイルが見つかりません" });
                continue;
            }
            const reason = await this.deleteOne(path.join(directory, name));
            if (reason == null) {
                deleted.push(name);
            } else {
                failed.push({ name, reason });
            }
        }
        this.log(
            `dashboard: delete kind=${kind} deleted=${deleted.length} failed=${failed.length} names=${deleted.join(",")}`,
        );
        return { ok: failed.length === 0, message: summarizeDelete(deleted.length, failed.length), deleted, failed };
    }

    // 削除できなかったときの理由を返す (成功は undefined)
    private async deleteOne(filePath: string): Promise<string | undefined> {
        try {
            // 一覧の作成後にシンボリックリンクなどへ差し替えられていないか確認する
            if (!(await lstat(filePath)).isFile()) {
                return "通常のファイルではありません";
            }
            await unlink(filePath);
            return undefined;
        } catch (error: unknown) {
            switch (errorCode(error)) {
                case "ENOENT":
                    return "ファイルが見つかりません";
                case "EACCES":
                case "EPERM":
                    return "削除する権限がありません";
                case "EROFS":
                    return "読み取り専用のため削除できません";
                default:
                    return "削除できませんでした";
            }
        }
    }
}

function summarizeDelete(deletedCount: number, failedCount: number): string {
    if (failedCount === 0) {
        return `${deletedCount} 件を削除しました`;
    }
    if (deletedCount === 0) {
        return `${failedCount} 件を削除できませんでした`;
    }
    return `${deletedCount} 件を削除し、${failedCount} 件は削除できませんでした`;
}
