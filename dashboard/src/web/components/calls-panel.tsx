import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeParty, formatDuration } from "@/lib/format";

import type { Call } from "../../shared/types.ts";

import { CallStateBadge } from "./status-badge.tsx";

export function CallsPanel({ calls, elapsedSec }: { calls: Call[]; elapsedSec: number }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle>通話状況</CardTitle>
            </CardHeader>
            <CardContent>
                {calls.length === 0 ? (
                    <p className="text-muted-foreground">通話中のチャネルはありません</p>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>チャネル</TableHead>
                                <TableHead>状態</TableHead>
                                <TableHead>経過時間</TableHead>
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
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </CardContent>
        </Card>
    );
}
