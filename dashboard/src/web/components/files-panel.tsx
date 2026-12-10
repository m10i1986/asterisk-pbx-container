import { RefreshCw, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { deleteFiles, fetchFileListing, uploadFile } from "@/lib/api";
import { formatBytes } from "@/lib/format";

import {
    DEFAULT_FAX_QUALITY,
    type DeleteResponseBody,
    FAX_QUALITIES,
    type FaxQuality,
    type FileKind,
    type FileListing,
    isFaxQuality,
    MAX_UPLOAD_BYTES,
    type ManagedFile,
    planUpload,
    splitFileName,
    UPLOAD_EXTENSIONS,
    type UploadResponseBody,
} from "../../shared/file-manager.ts";

type SectionDefinition = {
    kind: FileKind;
    title: string;
    description: string;
};

const SECTIONS: readonly SectionDefinition[] = [
    {
        kind: "mp3",
        title: "MP3",
        description: "「発信」の MP3 再生で選べる音源です。MP3 (.mp3) だけをアップロードできます",
    },
    {
        kind: "tmp",
        title: "tmp (FAX)",
        description:
            "FAX の送信・受信ファイルの置き場です。PDF または TIFF をアップロードできます (PDF は選んだ画質で TIFF へ変換して保存します)",
    },
];

// アップロードで保存名に使えない文字を "_" へ置き換えた、保存名の初期値
function suggestBaseName(fileName: string): string {
    return splitFileName(fileName)
        .base.replace(/[^A-Za-z0-9._-]/g, "_")
        .slice(0, 128);
}

type Props = {
    // このタブが表示されているとき true (表示されるたびに一覧を取り直す)
    isActive: boolean;
    // ファイルを追加・削除したとき (発信パネルの選択肢を更新するために使う)
    onChanged: () => void;
};

export function FilesPanel({ isActive, onChanged }: Props) {
    const [listing, setListing] = useState<FileListing>({ mp3: [], tmp: [] });
    const [error, setError] = useState<string>();
    const [isLoading, setIsLoading] = useState(false);

    const reload = useCallback(async (): Promise<void> => {
        setIsLoading(true);
        try {
            setListing(await fetchFileListing());
            setError(undefined);
        } catch {
            setError("ファイル一覧を取得できませんでした");
        } finally {
            setIsLoading(false);
        }
    }, []);

    // 受信した FAX など、画面の外で増減するため、タブを開くたびに取り直す
    useEffect(() => {
        if (isActive) {
            void reload();
        }
    }, [isActive, reload]);

    return (
        <>
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" disabled={isLoading} onClick={() => void reload()}>
                    <RefreshCw />
                    一覧を更新
                </Button>
                {error != null && (
                    <span role="alert" className="text-destructive text-sm">
                        {error}
                    </span>
                )}
            </div>
            {SECTIONS.map((section) => (
                <FileSection
                    key={section.kind}
                    section={section}
                    files={listing[section.kind]}
                    reload={reload}
                    onChanged={onChanged}
                />
            ))}
        </>
    );
}

type SectionProps = {
    section: SectionDefinition;
    files: ManagedFile[];
    reload: () => Promise<void>;
    onChanged: () => void;
};

function FileSection({ section, files, reload, onChanged }: SectionProps) {
    const { kind } = section;
    const ids = { file: useId(), name: useId(), quality: useId() };

    // アップロード
    const [file, setFile] = useState<File>();
    const [baseName, setBaseName] = useState("");
    const [quality, setQuality] = useState<FaxQuality>(DEFAULT_FAX_QUALITY);
    // 同じファイルを続けて選べるよう、アップロード後に入力欄を作り直すための番号
    const [inputKey, setInputKey] = useState(0);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadResult, setUploadResult] = useState<UploadResponseBody>();

    // 削除
    const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
    const [phase, setPhase] = useState<"idle" | "confirming" | "deleting">("idle");
    const [deleteResult, setDeleteResult] = useState<DeleteResponseBody>();

    const extension = file == null ? "" : splitFileName(file.name).extension;
    const plan = file == null ? undefined : planUpload(kind, `${baseName}${extension}`);
    const isConversion = plan != null && "savedName" in plan && plan.isConversion;
    const savedName = plan != null && "savedName" in plan ? plan.savedName : undefined;
    const isTooLarge = file != null && file.size > MAX_UPLOAD_BYTES[kind];
    const isDuplicate = savedName != null && files.some((candidate) => candidate.name === savedName);
    const uploadProblem =
        plan != null && "error" in plan
            ? plan.error
            : isTooLarge
              ? `ファイルが大きすぎます (上限 ${MAX_UPLOAD_BYTES[kind] / 1024 / 1024} MiB)`
              : isDuplicate
                ? "同名のファイルが既にあります。保存名を変えてください"
                : undefined;
    const canUpload = file != null && savedName != null && uploadProblem == null && !isUploading;

    // 一覧から消えたファイルは選択から外す
    const selectedNames = files.filter((candidate) => selection.has(candidate.name)).map((candidate) => candidate.name);
    const isAllSelected = files.length > 0 && selectedNames.length === files.length;

    function chooseFile(next: File | undefined): void {
        setFile(next);
        setBaseName(next == null ? "" : suggestBaseName(next.name));
        setUploadResult(undefined);
    }

    async function upload(): Promise<void> {
        if (file == null || !canUpload) {
            return;
        }
        setIsUploading(true);
        setUploadResult(undefined);
        const result = await uploadFile(kind, `${baseName}${extension}`, isConversion ? quality : undefined, file);
        setUploadResult(result);
        setIsUploading(false);
        if (result.ok) {
            chooseFile(undefined);
            setInputKey((key) => key + 1);
            onChanged();
        }
        // 失敗 (同名など) でも、ほかの操作で状態が変わっていることがあるため取り直す
        await reload();
    }

    function toggle(name: string, isChecked: boolean): void {
        setPhase("idle");
        setSelection((previous) => {
            const next = new Set(previous);
            if (isChecked) {
                next.add(name);
            } else {
                next.delete(name);
            }
            return next;
        });
    }

    function toggleAll(isChecked: boolean): void {
        setPhase("idle");
        setSelection(isChecked ? new Set(files.map((candidate) => candidate.name)) : new Set());
    }

    async function remove(): Promise<void> {
        setPhase("deleting");
        setDeleteResult(undefined);
        const result = await deleteFiles({ kind, names: selectedNames });
        setDeleteResult(result);
        // 削除できなかったものだけ選択に残す
        setSelection(new Set(result.failed.map((failure) => failure.name)));
        setPhase("idle");
        if (result.deleted.length > 0) {
            onChanged();
        }
        await reload();
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>{section.title}</CardTitle>
                <CardDescription>{section.description}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-6">
                <form
                    className="grid gap-4 sm:grid-cols-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void upload();
                    }}
                >
                    <div className="grid gap-2 sm:col-span-2">
                        <Label htmlFor={ids.file}>アップロードするファイル</Label>
                        <Input
                            key={inputKey}
                            id={ids.file}
                            type="file"
                            accept={UPLOAD_EXTENSIONS[kind].join(",")}
                            disabled={isUploading}
                            className="file:mr-3 file:border-0 file:bg-transparent file:font-medium file:text-sm"
                            onChange={(event) => chooseFile(event.target.files?.[0])}
                        />
                    </div>
                    {file != null && (
                        <>
                            <div className="grid gap-2">
                                <Label htmlFor={ids.name}>保存名</Label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        id={ids.name}
                                        value={baseName}
                                        disabled={isUploading}
                                        maxLength={128}
                                        autoComplete="off"
                                        aria-invalid={uploadProblem != null}
                                        onChange={(event) => {
                                            setBaseName(event.target.value);
                                            setUploadResult(undefined);
                                        }}
                                    />
                                    <span className="text-muted-foreground text-sm">
                                        {kind === "mp3" ? ".mp3" : ".tiff"}
                                    </span>
                                </div>
                                <p className="text-muted-foreground text-xs">
                                    {`${file.name} (${formatBytes(file.size)})`}
                                    {isConversion && " を TIFF へ変換して保存します"}
                                </p>
                            </div>
                            {isConversion && (
                                <div className="grid gap-2">
                                    <Label htmlFor={ids.quality}>FAX の画質 (変換時)</Label>
                                    <Select
                                        id={ids.quality}
                                        value={quality}
                                        disabled={isUploading}
                                        onChange={(event) => {
                                            if (isFaxQuality(event.target.value)) {
                                                setQuality(event.target.value);
                                            }
                                        }}
                                    >
                                        {FAX_QUALITIES.map((candidate) => (
                                            <option key={candidate.id} value={candidate.id}>
                                                {`${candidate.label} ${candidate.resolution} dpi`}
                                            </option>
                                        ))}
                                    </Select>
                                </div>
                            )}
                            {uploadProblem != null && (
                                <p className="text-destructive text-xs sm:col-span-2">{uploadProblem}</p>
                            )}
                        </>
                    )}
                    <div className="sm:col-span-2">
                        <Button type="submit" disabled={!canUpload}>
                            <Upload />
                            {isUploading
                                ? isConversion
                                    ? "変換中… (数十秒かかることがあります)"
                                    : "アップロード中…"
                                : isConversion
                                  ? "変換してアップロード"
                                  : "アップロード"}
                        </Button>
                    </div>
                </form>
                <div aria-live="polite">
                    {uploadResult != null && (
                        <Alert
                            variant={uploadResult.ok ? "default" : "destructive"}
                            role={uploadResult.ok ? "status" : "alert"}
                        >
                            <AlertDescription>{uploadResult.message}</AlertDescription>
                        </Alert>
                    )}
                </div>

                <div className="grid gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        {phase === "confirming" ? (
                            <>
                                <p className="mr-2 text-sm">
                                    {`選択した ${selectedNames.length} 件を削除します。元に戻せません。よろしいですか?`}
                                </p>
                                <Button type="button" onClick={() => void remove()}>
                                    <Trash2 />
                                    削除する
                                </Button>
                                <Button type="button" variant="outline" onClick={() => setPhase("idle")}>
                                    キャンセル
                                </Button>
                            </>
                        ) : (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={selectedNames.length === 0 || phase === "deleting"}
                                onClick={() => setPhase("confirming")}
                            >
                                <Trash2 />
                                {phase === "deleting" ? "削除中…" : `選択した ${selectedNames.length} 件を削除`}
                            </Button>
                        )}
                        <span className="text-muted-foreground text-xs">{`${files.length} 件`}</span>
                    </div>
                    <div aria-live="polite">
                        {deleteResult != null && (
                            <Alert
                                variant={deleteResult.ok ? "default" : "destructive"}
                                role={deleteResult.ok ? "status" : "alert"}
                            >
                                <AlertDescription>
                                    <div>{deleteResult.message}</div>
                                    {deleteResult.failed.map((failure) => (
                                        <div key={failure.name} className="break-all">
                                            {`${failure.name}: ${failure.reason}`}
                                        </div>
                                    ))}
                                </AlertDescription>
                            </Alert>
                        )}
                    </div>
                    {files.length === 0 ? (
                        <p className="text-muted-foreground">ファイルはありません</p>
                    ) : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-8">
                                        <input
                                            type="checkbox"
                                            aria-label={`${section.title} のファイルをすべて選択`}
                                            checked={isAllSelected}
                                            ref={(element) => {
                                                if (element != null) {
                                                    element.indeterminate = selectedNames.length > 0 && !isAllSelected;
                                                }
                                            }}
                                            onChange={(event) => toggleAll(event.target.checked)}
                                        />
                                    </TableHead>
                                    <TableHead>ファイル名</TableHead>
                                    <TableHead className="text-right">サイズ</TableHead>
                                    <TableHead>更新日時</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {files.map((candidate) => (
                                    <TableRow key={candidate.name}>
                                        <TableCell>
                                            <input
                                                type="checkbox"
                                                aria-label={`${candidate.name} を選択`}
                                                checked={selection.has(candidate.name)}
                                                onChange={(event) => toggle(candidate.name, event.target.checked)}
                                            />
                                        </TableCell>
                                        <TableCell className="whitespace-normal break-all">{candidate.name}</TableCell>
                                        <TableCell className="text-right tabular-nums">
                                            {formatBytes(candidate.sizeBytes)}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground tabular-nums">
                                            {new Date(candidate.modifiedAtMs).toLocaleString("ja-JP")}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
