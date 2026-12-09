import { Clock, PhoneCall, Server, Signal } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { formatUptime } from "@/lib/format";

import type { DashboardState } from "../../shared/types.ts";

type TileProps = {
    icon: ReactNode;
    label: string;
    value: string;
    sub: string;
};

function Tile({ icon, label, value, sub }: TileProps) {
    return (
        <Card>
            <CardContent className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-muted-foreground text-xs">
                    {icon}
                    {label}
                </div>
                <div className="font-semibold text-2xl tabular-nums">{value}</div>
                <div className="text-muted-foreground text-xs">{sub}</div>
            </CardContent>
        </Card>
    );
}

export function SummaryTiles({ state, elapsedSec }: { state: DashboardState; elapsedSec: number }) {
    const registeredCount = state.registrations.filter((item) => item.status === "Registered").length;
    const channelCount = state.calls.reduce((sum, call) => sum + call.channels.length, 0);
    const startedAtMs = state.core.startedAtMs;
    const uptime = startedAtMs == null ? "-" : formatUptime((state.generatedAtMs - startedAtMs) / 1000 + elapsedSec);
    const version = state.core.version == null ? "" : `Asterisk ${state.core.version}`;

    return (
        <section aria-label="サマリ" className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
            <Tile
                icon={<Signal className="size-4" />}
                label="登録 (アウトバウンド)"
                value={`${registeredCount} / ${state.registrations.length}`}
                sub="Registered / 全体"
            />
            <Tile
                icon={<PhoneCall className="size-4" />}
                label="通話中"
                value={String(state.calls.length)}
                sub={`チャネル ${channelCount}`}
            />
            <Tile
                icon={<Server className="size-4" />}
                label="エンドポイント"
                value={String(state.endpoints.length)}
                sub={`連絡先 ${state.contacts.length}`}
            />
            <Tile icon={<Clock className="size-4" />} label="稼働時間" value={uptime} sub={version} />
        </section>
    );
}
