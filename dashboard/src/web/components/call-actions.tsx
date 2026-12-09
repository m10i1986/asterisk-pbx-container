import { PhoneOff, Reply } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requestHangup, requestRespond } from "@/lib/api";

import {
    COMMON_RESPONSE_CODES,
    isRespondableChannel,
    planResponse,
    REDIRECT_TARGET_PATTERN,
    type ResponsePlan,
} from "../../shared/call-control.ts";
import type { Call, OriginateResponseBody } from "../../shared/types.ts";

type Mode = "idle" | "confirm-respond" | "confirm-hangup" | "sending";

// 入力欄の文字列 → 応答コード (3 桁の数字だけ。それ以外は NaN)
function parseCode(text: string): number {
    return /^[0-9]{3}$/.test(text) ? Number(text) : Number.NaN;
}

function describePlan(plan: ResponsePlan, code: number): string {
    switch (plan.kind) {
        case "final":
            return `SIP ${code} を返して着信を終了します`;
        case "ringing":
            return "SIP 180 (呼出中) を返します。着信は保留のままです";
        case "progress":
            return "SIP 183 (進行中) を返します。着信は保留のままです";
        case "answer":
            return "SIP 200 を返して応答します。通話状態になります";
        case "redirect":
            return "SIP 302 を返して、転送先へ誘導し着信を終了します";
    }
}

type Props = {
    call: Call;
    isAmiConnected: boolean;
    onResult: (result: OriginateResponseBody) => void;
};

/**
 * 通話ごとの操作: 着信中なら SIP 応答コードを返す、通話中・着信中を問わず切断する
 */
export function CallActions({ call, isAmiConnected, onResult }: Props) {
    const ids = { code: useId(), codeList: useId(), target: useId() };
    const [mode, setMode] = useState<Mode>("idle");
    const [codeText, setCodeText] = useState("486");
    const [target, setTarget] = useState("sip:");

    const respondable = call.channels.find(isRespondableChannel);
    const code = parseCode(codeText);
    const planResult = planResponse(code);
    const isRedirect = planResult.ok && planResult.plan.kind === "redirect";
    const isTargetValid = !isRedirect || REDIRECT_TARGET_PATTERN.test(target);
    // 応答コードが空のときは、コードを返さず CANCEL (切断) にする
    const isBlank = codeText === "";
    const canRespond = isAmiConnected && (isBlank || (planResult.ok && isTargetValid));
    // 応答前の通話 (呼出中) の切断は、発信側のチャネルには CANCEL として送られる
    const isUnanswered = call.channels.every((channel) => channel.state !== "Up");
    const isLocked = mode !== "idle";

    async function execute(run: () => Promise<OriginateResponseBody>): Promise<void> {
        setMode("sending");
        const result = await run();
        onResult(result);
        setMode("idle");
    }

    return (
        <div className="grid gap-2">
            {respondable != null && (
                <div className="grid gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            id={ids.code}
                            className="w-20"
                            aria-label="SIP 応答コード"
                            value={codeText}
                            disabled={isLocked}
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={3}
                            list={ids.codeList}
                            aria-invalid={!isBlank && !planResult.ok}
                            onChange={(event) => {
                                setCodeText(event.target.value.trim());
                                setMode("idle");
                            }}
                        />
                        <datalist id={ids.codeList}>
                            {COMMON_RESPONSE_CODES.map((candidate) => (
                                <option key={candidate} value={String(candidate)} />
                            ))}
                        </datalist>
                        {mode === "confirm-respond" ? (
                            <>
                                <Button
                                    size="sm"
                                    disabled={!canRespond}
                                    onClick={() =>
                                        void execute(() =>
                                            isBlank
                                                ? requestHangup({ callId: call.id })
                                                : requestRespond({
                                                      channel: respondable.channel,
                                                      code,
                                                      target: isRedirect ? target : undefined,
                                                  }),
                                        )
                                    }
                                >
                                    <Reply />
                                    {isBlank ? "CANCEL する" : "返す"}
                                </Button>
                                <Button size="sm" variant="outline" onClick={() => setMode("idle")}>
                                    キャンセル
                                </Button>
                            </>
                        ) : (
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={!canRespond || isLocked}
                                onClick={() => setMode("confirm-respond")}
                            >
                                <Reply />
                                {isBlank ? "CANCEL (コードなし)" : "応答コードを返す"}
                            </Button>
                        )}
                    </div>
                    {isRedirect && (
                        <Input
                            id={ids.target}
                            aria-label="302 の転送先 (SIP URI)"
                            value={target}
                            disabled={isLocked}
                            autoComplete="off"
                            maxLength={256}
                            placeholder="sip:user@host"
                            aria-invalid={!isTargetValid}
                            onChange={(event) => {
                                setTarget(event.target.value.trim());
                                setMode("idle");
                            }}
                        />
                    )}
                    {!isBlank && !planResult.ok && (
                        <p className="whitespace-normal text-destructive text-xs">{planResult.reason}</p>
                    )}
                    {isRedirect && !isTargetValid && (
                        <p className="whitespace-normal text-destructive text-xs">
                            転送先は sip:user@host 形式で入力してください
                        </p>
                    )}
                    {mode === "confirm-respond" && isBlank && (
                        <p className="whitespace-normal text-xs">
                            応答コードを返さず、この通話を CANCEL (切断) します。よろしいですか?
                        </p>
                    )}
                    {mode === "confirm-respond" && !isBlank && planResult.ok && (
                        <p className="whitespace-normal text-xs">{`${describePlan(planResult.plan, code)}。よろしいですか?`}</p>
                    )}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
                {mode === "confirm-hangup" ? (
                    <>
                        <span className="whitespace-normal text-xs">
                            {isUnanswered
                                ? "呼出中の通話を CANCEL (切断) します。よろしいですか?"
                                : "この通話を切断します。よろしいですか?"}
                        </span>
                        <Button
                            size="sm"
                            variant="outline"
                            className="border-destructive text-destructive"
                            onClick={() => void execute(() => requestHangup({ callId: call.id }))}
                        >
                            <PhoneOff />
                            切断する
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setMode("idle")}>
                            キャンセル
                        </Button>
                    </>
                ) : (
                    <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive"
                        disabled={!isAmiConnected || isLocked}
                        onClick={() => setMode("confirm-hangup")}
                    >
                        <PhoneOff />
                        {mode === "sending" ? "実行中…" : isUnanswered ? "CANCEL (切断)" : "切断"}
                    </Button>
                )}
            </div>
        </div>
    );
}
