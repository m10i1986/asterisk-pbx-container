import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDuration } from "@/lib/format";

import type { Registration } from "../../shared/types.ts";

import { RegistrationBadge } from "./status-badge.tsx";

export function RegistrationsPanel({
    registrations,
    elapsedSec,
}: {
    registrations: Registration[];
    elapsedSec: number;
}) {
    return (
        <Card>
            <CardHeader>
                <CardTitle>登録状況 (アウトバウンド)</CardTitle>
            </CardHeader>
            <CardContent>
                {registrations.length === 0 ? (
                    <p className="text-muted-foreground">登録設定がありません</p>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>名前</TableHead>
                                <TableHead>登録先</TableHead>
                                <TableHead>状態</TableHead>
                                <TableHead>次回更新まで</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {registrations.map((item) => (
                                <TableRow key={item.name}>
                                    <TableCell>{item.name}</TableCell>
                                    <TableCell className="whitespace-normal break-all">{item.serverUri}</TableCell>
                                    <TableCell>
                                        <RegistrationBadge status={item.status} />
                                    </TableCell>
                                    <TableCell className="tabular-nums">
                                        {item.nextRegistrationSec == null
                                            ? "-"
                                            : formatDuration(item.nextRegistrationSec - elapsedSec)}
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
