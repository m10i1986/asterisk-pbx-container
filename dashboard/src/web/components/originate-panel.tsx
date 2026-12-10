import { PhoneOutgoing } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { fetchMediaFiles, requestOriginate } from "@/lib/api";

import {
    CALL_FUNCTIONS,
    type CallFunctionId,
    DESTINATION_PATTERN,
    findCallFunction,
    NON_DIALABLE_ENDPOINTS,
} from "../../shared/call-functions.ts";
import type { Endpoint, MediaFiles, OriginateResponseBody } from "../../shared/types.ts";

type Phase = "editing" | "confirming" | "sending";

const EMPTY_MEDIA: MediaFiles = { mp3: [], tiff: [] };

type Props = {
    endpoints: Endpoint[];
    isAmiConnected: boolean;
    // ファイル管理でファイルが増減するたびに変わる値 (選択肢を取り直す合図)
    filesRevision: number;
};

export function OriginatePanel({ endpoints, isAmiConnected, filesRevision }: Props) {
    const ids = { endpoint: useId(), function: useId(), destination: useId(), media: useId() };
    const [endpoint, setEndpoint] = useState("");
    const [functionId, setFunctionId] = useState<CallFunctionId>("mp3");
    const [destination, setDestination] = useState("");
    const [media, setMedia] = useState("");
    const [files, setFiles] = useState<MediaFiles>(EMPTY_MEDIA);
    const [filesError, setFilesError] = useState<string>();
    const [phase, setPhase] = useState<Phase>("editing");
    const [result, setResult] = useState<OriginateResponseBody>();

    // 機能を切り替えるたび、またはファイル管理で増減したときにファイル一覧を取り直す (FAX の TIFF は随時増減するため)
    // biome-ignore lint/correctness/useExhaustiveDependencies: functionId・filesRevision は再取得の合図として使う
    useEffect(() => {
        let isCancelled = false;
        fetchMediaFiles().then(
            (next) => {
                if (!isCancelled) {
                    setFiles(next);
                    setFilesError(undefined);
                }
            },
            () => {
                if (!isCancelled) {
                    setFilesError("ファイル一覧を取得できませんでした");
                }
            },
        );
        return () => {
            isCancelled = true;
        };
    }, [functionId, filesRevision]);

    const definition = findCallFunction(functionId);
    const mediaKind = definition?.media ?? "none";
    const mediaNames = mediaKind === "mp3" ? files.mp3 : mediaKind === "tiff" ? files.tiff : [];
    const dialable = endpoints.filter((candidate) => !NON_DIALABLE_ENDPOINTS.includes(candidate.name));

    const isEndpointValid = dialable.some((candidate) => candidate.name === endpoint);
    const isDestinationValid = DESTINATION_PATTERN.test(destination);
    const isMediaValid = mediaKind === "none" || mediaNames.includes(media);
    const canSubmit = isAmiConnected && isEndpointValid && isDestinationValid && isMediaValid;
    const isLocked = phase !== "editing";

    function edit(update: () => void): void {
        update();
        setPhase("editing");
        setResult(undefined);
    }

    async function execute(): Promise<void> {
        setPhase("sending");
        setResult(undefined);
        const response = await requestOriginate({
            endpoint,
            function: functionId,
            destination,
            media: mediaKind === "none" ? undefined : media,
        });
        setResult(response);
        setPhase("editing");
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>発信</CardTitle>
                <CardDescription>
                    エンドポイントから発信し、応答後に選んだ機能を実行します。発信は実際に通話・通信料金が発生します
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <form
                    className="grid gap-4 sm:grid-cols-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (canSubmit && phase === "editing") {
                            setPhase("confirming");
                        }
                    }}
                >
                    <div className="grid gap-2">
                        <Label htmlFor={ids.endpoint}>エンドポイント (発信元)</Label>
                        <Select
                            id={ids.endpoint}
                            value={endpoint}
                            disabled={isLocked}
                            onChange={(event) => edit(() => setEndpoint(event.target.value))}
                        >
                            <option value="">選択してください</option>
                            {dialable.map((candidate) => (
                                <option key={candidate.name} value={candidate.name}>
                                    {`${candidate.name} (${candidate.deviceState})`}
                                </option>
                            ))}
                        </Select>
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor={ids.function}>機能</Label>
                        <Select
                            id={ids.function}
                            value={functionId}
                            disabled={isLocked}
                            onChange={(event) =>
                                edit(() => {
                                    setFunctionId(event.target.value as CallFunctionId);
                                    setMedia("");
                                })
                            }
                        >
                            {CALL_FUNCTIONS.map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                    {candidate.label}
                                </option>
                            ))}
                        </Select>
                        <p className="text-muted-foreground text-xs">{definition?.description}</p>
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor={ids.destination}>発信先 (数字のみ)</Label>
                        <Input
                            id={ids.destination}
                            value={destination}
                            disabled={isLocked}
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={20}
                            placeholder="例: 0312345678"
                            aria-invalid={destination !== "" && !isDestinationValid}
                            onChange={(event) => edit(() => setDestination(event.target.value.trim()))}
                        />
                        {destination !== "" && !isDestinationValid && (
                            <p className="text-destructive text-xs">2〜20 桁の半角数字で入力してください</p>
                        )}
                    </div>
                    {mediaKind !== "none" && (
                        <div className="grid gap-2">
                            <Label htmlFor={ids.media}>
                                {mediaKind === "mp3" ? "再生音源 (MP3)" : "送信ファイル (TIFF)"}
                            </Label>
                            <Select
                                id={ids.media}
                                value={media}
                                disabled={isLocked}
                                onChange={(event) => edit(() => setMedia(event.target.value))}
                            >
                                <option value="">選択してください</option>
                                {mediaNames.map((name) => (
                                    <option key={name} value={name}>
                                        {name}
                                    </option>
                                ))}
                            </Select>
                            {filesError != null ? (
                                <p className="text-destructive text-xs">{filesError}</p>
                            ) : (
                                mediaNames.length === 0 && (
                                    <p className="text-muted-foreground text-xs">選べるファイルがありません</p>
                                )
                            )}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                        {phase === "confirming" ? (
                            <>
                                <p className="mr-2 text-sm">
                                    {`${endpoint} から ${destination} へ「${definition?.label}」${media === "" ? "" : ` (${media})`}を実行します。よろしいですか?`}
                                </p>
                                <Button type="button" onClick={() => void execute()}>
                                    <PhoneOutgoing />
                                    発信する
                                </Button>
                                <Button type="button" variant="outline" onClick={() => setPhase("editing")}>
                                    キャンセル
                                </Button>
                            </>
                        ) : (
                            <Button type="submit" disabled={!canSubmit || phase === "sending"}>
                                <PhoneOutgoing />
                                {phase === "sending" ? "発信中… (応答まで最大 40 秒)" : "実行"}
                            </Button>
                        )}
                        {!isAmiConnected && (
                            <span className="text-destructive text-xs">
                                Asterisk (AMI) に接続できないため実行できません
                            </span>
                        )}
                    </div>
                </form>
                <div aria-live="polite">
                    {result != null && (
                        <Alert variant={result.ok ? "default" : "destructive"} role={result.ok ? "status" : "alert"}>
                            <AlertDescription>{result.message}</AlertDescription>
                        </Alert>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
