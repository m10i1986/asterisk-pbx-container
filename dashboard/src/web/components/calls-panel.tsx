import { useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeParty, formatDuration } from "@/lib/format";

import type { Call, OriginateResponseBody } from "../../shared/types.ts";

import { CallActions } from "./call-actions.tsx";
import { CallStateBadge } from "./status-badge.tsx";

type Props = { calls: Call[]; elapsedSec: number; isAmiConnected: boolean };

export function CallsPanel({ calls, elapsedSec, isAmiConnected }: Props) {
    // 操作の結果。通話が消えても読めるよう、行ではなくパネルに表示する
    const [result, setResult] = useState<OriginateResponseBody>();

    return (
        <Card>
            <CardHeader>
                <CardTitle>通話状況</CardTitle>
                <CardDescription>
                    通話は切断できます。着信保留 (func_incoming_hold) 中の着信には、SIP 応答コード (100〜699) を返せます
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div aria-live="polite">
                    {result != null && (
                        <Alert variant={result.ok ? "default" : "destructive"} role={result.ok ? "status" : "alert"}>
                            <AlertDescription>{result.message}</AlertDescription>
                        </Alert>
                    )}
                </div>
                {calls.length === 0 ? (
                    <p className="text-muted-foreground">通話中のチャネルはありません</p>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>チャネル</TableHead>
                                <TableHead>状態</TableHead>
                                <TableHead>経過時間</TableHead>
                                <TableHead>操作</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {calls.map((call) => (
                                <TableRow key={call.id}>
                                    <TableCell className="whitespace-normal">
                                        {call.channels.map((channel) => (
                                            <div key={channel.channel} className="py-1">
                                                <div className="break-all">{channel.channel}</div>
                                                <div className="text-muted-foreground text-xs">
                                                    {`発信: ${describeParty(channel.callerIdNumber, channel.callerIdName)}`}
                                                    {` / 相手: ${describeParty(channel.connectedNumber, channel.connectedName)}`}
                                                    {` / 内線: ${channel.exten || "-"}`}
                                                    {` / ${channel.application || "-"}`}
                                                </div>
                                            </div>
                                        ))}
                                    </TableCell>
                                    <TableCell>
                                        <CallStateBadge
                                            state={[...new Set(call.channels.map((channel) => channel.state))].join(
                                                ", ",
                                            )}
                                        />
                                    </TableCell>
                                    <TableCell className="tabular-nums">
                                        {formatDuration(call.durationSec + elapsedSec)}
                                    </TableCell>
                                    <TableCell className="whitespace-normal">
                                        <CallActions call={call} isAmiConnected={isAmiConnected} onResult={setResult} />
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </CardContent>
        </Card>
    );
}
