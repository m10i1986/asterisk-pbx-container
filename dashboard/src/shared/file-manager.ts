// ファイル管理 (アップロード・削除) の定義 (サーバの検証とブラウザの入力補助で共有する)

import { MEDIA_NAME_PATTERN } from "./call-functions.ts";

// 管理できる置き場: mp3 は MP3 の置き場 (MEDIA_MP3_DIR)、tmp は FAX 用の作業ディレクトリ (MEDIA_FAX_DIR)
export type FileKind = "mp3" | "tmp";

export const FILE_KINDS: readonly FileKind[] = ["mp3", "tmp"];

export function isFileKind(value: unknown): value is FileKind {
    return typeof value === "string" && (FILE_KINDS as readonly string[]).includes(value);
}

// 一覧・削除の対象にする拡張子 (小文字)
export const LISTED_EXTENSIONS: Record<FileKind, readonly string[]> = {
    mp3: [".mp3"],
    tmp: [".pdf", ".tiff", ".tif"],
};

// アップロードできる拡張子 (小文字)。tmp の .pdf は TIFF へ変換して保存する
export const UPLOAD_EXTENSIONS: Record<FileKind, readonly string[]> = {
    mp3: [".mp3"],
    tmp: [".pdf", ".tiff", ".tif"],
};

const MIB = 1024 * 1024;

// 1 ファイルのアップロード上限 (バイト)
export const MAX_UPLOAD_BYTES: Record<FileKind, number> = {
    mp3: 200 * MIB,
    tmp: 50 * MIB,
};

// 一度に削除できる件数の上限
export const MAX_DELETE_FILES = 100;

// FAX 画質 (PDF → TIFF 変換の解像度)。dpi は横x縦
export type FaxQuality = "normal" | "fine" | "superfine";

export type FaxQualityDefinition = {
    id: FaxQuality;
    label: string;
    resolution: string;
};

export const FAX_QUALITIES: readonly FaxQualityDefinition[] = [
    { id: "normal", label: "normal (標準)", resolution: "204x98" },
    { id: "fine", label: "fine (高画質)", resolution: "204x196" },
    { id: "superfine", label: "superfine (超高画質)", resolution: "204x392" },
];

export const DEFAULT_FAX_QUALITY: FaxQuality = "fine";

export function isFaxQuality(value: unknown): value is FaxQuality {
    return FAX_QUALITIES.some((candidate) => candidate.id === value);
}

// 一覧に表示する 1 ファイル。name は拡張子付き
export type ManagedFile = {
    name: string;
    sizeBytes: number;
    // 更新日時 (エポックミリ秒)
    modifiedAtMs: number;
};

export type FileListing = Record<FileKind, ManagedFile[]>;

// アップロード後の保存内容
export type UploadPlan = {
    // 保存するファイル名 (拡張子付き)
    savedName: string;
    // PDF から TIFF へ変換するか
    isConversion: boolean;
};

/**
 * ファイル名を拡張子 (小文字、ドット付き) と、それより前の部分に分ける
 */
export function splitFileName(fileName: string): { base: string; extension: string } {
    const index = fileName.lastIndexOf(".");
    if (index <= 0) {
        return { base: fileName, extension: "" };
    }
    return { base: fileName.slice(0, index), extension: fileName.slice(index).toLowerCase() };
}

/**
 * アップロードするファイル名から、保存名と変換の要否を決める
 *
 * 保存名はダイヤルプランが拡張子を付けて参照するため、MP3 は `.mp3`、TIFF は `.tiff` (`.tif` と PDF も) に揃える
 *
 * @returns 保存できないときは error に理由を入れて返す
 */
export function planUpload(kind: FileKind, fileName: string): UploadPlan | { error: string } {
    const { base, extension } = splitFileName(fileName);
    if (!UPLOAD_EXTENSIONS[kind].includes(extension)) {
        return {
            error:
                kind === "mp3"
                    ? "MP3 (.mp3) のファイルだけアップロードできます"
                    : "PDF (.pdf) または TIFF (.tiff / .tif) のファイルだけアップロードできます",
        };
    }
    if (!MEDIA_NAME_PATTERN.test(base)) {
        return { error: "保存名には半角英数字と . _ - だけを使えます (128 文字まで)" };
    }
    if (kind === "mp3") {
        return { savedName: `${base}.mp3`, isConversion: false };
    }
    return { savedName: `${base}.tiff`, isConversion: extension === ".pdf" };
}

// ブラウザ → サーバ: 削除の依頼
export type DeleteFilesRequest = {
    kind: FileKind;
    // 一覧に表示している名前 (拡張子付き)
    names: string[];
};

export type DeleteFailure = {
    name: string;
    reason: string;
};

// サーバ → ブラウザ: アップロードの結果
export type UploadResponseBody = {
    ok: boolean;
    message: string;
    // 保存したファイル名
    savedName?: string;
};

// サーバ → ブラウザ: 削除の結果 (一部だけ失敗することがある)
export type DeleteResponseBody = {
    ok: boolean;
    message: string;
    deleted: string[];
    failed: DeleteFailure[];
};
