import { EventEmitter } from "node:events";

import type { Call, CallChannel, Contact, CoreInfo, DashboardState, Endpoint, Registration } from "../shared/types.ts";

import type { AmiClient } from "./ami-client.ts";
import type { AmiMessage } from "./ami-parser.ts";
import { readRegistrationExpiries } from "./cli-registrations.ts";

// 変更通知をまとめる間隔 (イベントが連続しても問い合わせを増やさない)
const REFRESH_DEBOUNCE_MS = 300;
// イベントの取りこぼしを補正する定期更新
const FULL_REFRESH_INTERVAL_MS = 30_000;

type Section = "registrations" | "contacts" | "endpoints" | "calls" | "core";

// イベント名 → 再取得が必要な区分
const EVENT_SECTIONS: Record<string, Section[]> = {
    Registry: ["registrations"],
    ContactStatus: ["contacts", "endpoints"],
    DeviceStateChange: ["endpoints"],
    Newchannel: ["calls", "endpoints"],
    Newstate: ["calls"],
    NewCallerid: ["calls"],
    Hangup: ["calls", "endpoints"],
    BridgeEnter: ["calls"],
    BridgeLeave: ["calls"],
    Reload: ["registrations", "contacts", "endpoints", "core"],
    FullyBooted: ["core"],
};

/**
 * "HH:MM:SS" 形式の継続時間を秒へ変換する
 *
 * @returns 秒数 解釈できない場合は 0
 */
export function parseDuration(text: string | undefined): number {
    const parts = (text ?? "").split(":").map((part) => Number(part));
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
        return 0;
    }
    const [hours = 0, minutes = 0, seconds = 0] = parts;
    return hours * 3600 + minutes * 60 + seconds;
}

function toNumber(text: string | undefined): number | undefined {
    if (text == null || text === "") {
        return undefined;
    }
    const value = Number(text);
    return Number.isFinite(value) ? value : undefined;
}

// AMI の値のうち、表示しない文字列 (<unknown> など) を空にする
function cleanText(text: string | undefined): string {
    const value = text ?? "";
    return value === "<unknown>" ? "" : value;
}

export function toRegistration(message: AmiMessage): Registration {
    return {
        name: message.ObjectName ?? "",
        serverUri: message.ServerUri ?? "",
        status: message.Status ?? "Unknown",
    };
}

export function toContact(message: AmiMessage): Contact {
    const roundTripUsec = toNumber(message.RoundtripUsec);
    return {
        endpoint: message.EndpointName ?? message.Endpoint ?? "",
        uri: message.Uri ?? message.URI ?? "",
        status: message.Status ?? message.ContactStatus ?? "Unknown",
        roundTripMs: roundTripUsec == null ? undefined : Math.round(roundTripUsec / 1000),
        userAgent: message.UserAgent,
    };
}

export function toEndpoint(message: AmiMessage): Endpoint {
    return {
        name: message.ObjectName ?? "",
        deviceState: message.DeviceState ?? "Unknown",
        activeChannels: toNumber(message.ActiveChannels) ?? 0,
        transport: message.Transport,
    };
}

export function toCallChannel(message: AmiMessage): CallChannel {
    return {
        channel: message.Channel ?? "",
        state: message.ChannelStateDesc ?? "",
        callerIdNumber: cleanText(message.CallerIDNum),
        callerIdName: cleanText(message.CallerIDName),
        connectedNumber: cleanText(message.ConnectedLineNum),
        connectedName: cleanText(message.ConnectedLineName),
        exten: message.Exten ?? "",
        context: message.Context ?? "",
        application: message.Application ?? "",
        durationSec: parseDuration(message.Duration),
    };
}

/**
 * チャネルを Linkedid ごとにまとめて通話にする
 */
export function groupCalls(messages: AmiMessage[]): Call[] {
    const groups: Map<string, CallChannel[]> = new Map();
    for (const message of messages) {
        const id = message.Linkedid ?? message.Uniqueid ?? message.Channel ?? "";
        const channels = groups.get(id) ?? [];
        channels.push(toCallChannel(message));
        groups.set(id, channels);
    }
    const calls: Call[] = [];
    for (const [id, channels] of groups) {
        calls.push({ id, channels, durationSec: Math.max(...channels.map((channel) => channel.durationSec)) });
    }
    // 長い通話を先頭へ
    return calls.sort((left, right) => right.durationSec - left.durationSec);
}

type CollectorEvents = {
    change: [];
};

/**
 * AMI から状態を集め、DashboardState を保持する
 * イベントは「どの区分を再取得するか」の合図として使い、状態は都度 AMI から読み直す
 */
export class Collector extends EventEmitter<CollectorEvents> {
    private state: DashboardState = {
        generatedAtMs: Date.now(),
        isAmiConnected: false,
        core: {},
        registrations: [],
        contacts: [],
        endpoints: [],
        calls: [],
    };
    private dirtySections: Set<Section> = new Set();
    private refreshTimer?: NodeJS.Timeout;
    private fullRefreshTimer?: NodeJS.Timeout;
    private isRefreshing = false;
    // Asterisk の起動時刻 (エポックミリ秒)
    private startedAtMs?: number;

    constructor(
        private readonly ami: AmiClient,
        // 登録名 → 次回更新までの秒数 (テストで差し替える)
        private readonly readExpiries: () => Promise<Map<string, number>> = readRegistrationExpiries,
    ) {
        super();
        ami.on("connected", () => {
            this.state.isAmiConnected = true;
            this.state.lastError = undefined;
            this.markDirty(["registrations", "contacts", "endpoints", "calls", "core"]);
        });
        ami.on("disconnected", (reason) => {
            this.state.isAmiConnected = false;
            this.state.lastError = `AMI: ${reason}`;
            this.touch();
        });
        ami.on("event", (message) => {
            // CoreStatus の起動日時は Asterisk 側のローカル時刻 (TZ を無視して UTC になる) のため使わない
            // FullyBooted の Uptime (秒) から、受信時刻を基準に起動時刻を求める
            if (message.Event === "FullyBooted") {
                const uptimeSec = toNumber(message.Uptime);
                this.startedAtMs = uptimeSec == null ? undefined : Date.now() - uptimeSec * 1000;
            }
            const sections = EVENT_SECTIONS[message.Event ?? ""];
            if (sections != null) {
                this.markDirty(sections);
            }
        });
    }

    getState(): DashboardState {
        return this.state;
    }

    start(): void {
        this.fullRefreshTimer = setInterval(() => {
            if (this.ami.isConnected) {
                this.markDirty(["registrations", "contacts", "endpoints", "calls", "core"]);
            }
        }, FULL_REFRESH_INTERVAL_MS);
    }

    stop(): void {
        clearInterval(this.fullRefreshTimer);
        clearTimeout(this.refreshTimer);
    }

    private markDirty(sections: Section[]): void {
        for (const section of sections) {
            this.dirtySections.add(section);
        }
        if (this.refreshTimer == null) {
            this.refreshTimer = setTimeout(() => {
                this.refreshTimer = undefined;
                void this.refresh();
            }, REFRESH_DEBOUNCE_MS);
        }
    }

    private touch(): void {
        this.state = { ...this.state, generatedAtMs: Date.now() };
        this.emit("change");
    }

    private async refresh(): Promise<void> {
        // 取得中に来た要求は dirtySections に残し、完了後にもう一度実行する
        if (this.isRefreshing || !this.ami.isConnected) {
            return;
        }
        this.isRefreshing = true;
        const sections = [...this.dirtySections];
        this.dirtySections.clear();
        try {
            const results = await Promise.allSettled(sections.map((section) => this.fetchSection(section)));
            const next: DashboardState = { ...this.state };
            let lastError: string | undefined;
            results.forEach((result, index) => {
                if (result.status === "fulfilled") {
                    Object.assign(next, result.value);
                } else {
                    lastError = `${sections[index]}: ${result.reason instanceof Error ? result.reason.message : "error"}`;
                    this.dirtySections.add(sections[index] as Section);
                }
            });
            next.lastError = lastError;
            next.generatedAtMs = Date.now();
            this.state = next;
            this.emit("change");
        } finally {
            this.isRefreshing = false;
        }
        if (this.dirtySections.size > 0) {
            this.markDirty([]);
        }
    }

    private async fetchSection(section: Section): Promise<Partial<DashboardState>> {
        switch (section) {
            case "registrations": {
                // AuthDetail などの付随イベントにはパスワードが含まれるため、必ず種別で絞り込む
                const [events, expiries] = await Promise.all([
                    this.sendList("PJSIPShowRegistrationsOutbound"),
                    this.readExpiries(),
                ]);
                const registrations = events
                    .filter((event) => event.Event === "OutboundRegistrationDetail")
                    .map(toRegistration)
                    .map((registration) => ({ ...registration, nextRegistrationSec: expiries.get(registration.name) }));
                return { registrations: registrations.sort(byName) };
            }
            case "contacts": {
                const events = await this.sendList("PJSIPShowContacts");
                return { contacts: events.filter((event) => event.Event === "ContactList").map(toContact) };
            }
            case "endpoints": {
                const events = await this.sendList("PJSIPShowEndpoints");
                return { endpoints: events.filter((event) => event.Event === "EndpointList").map(toEndpoint) };
            }
            case "calls": {
                const events = await this.sendList("CoreShowChannels");
                return { calls: groupCalls(events.filter((event) => event.Event === "CoreShowChannel")) };
            }
            case "core": {
                return { core: await this.fetchCore() };
            }
        }
    }

    private async fetchCore(): Promise<CoreInfo> {
        const [settings, status] = await Promise.all([this.ami.send("CoreSettings"), this.ami.send("CoreStatus")]);
        return {
            version: settings.response.AsteriskVersion,
            startedAtMs: this.startedAtMs,
            currentCalls: toNumber(status.response.CoreCurrentCalls),
        };
    }

    /**
     * 一覧取得アクションを実行する
     * 該当なしのとき AMI は Error ("No Contacts found" など) を返すため、空配列として扱う
     */
    private async sendList(action: string): Promise<AmiMessage[]> {
        try {
            return (await this.ami.send(action)).events;
        } catch (error: unknown) {
            if (error instanceof Error && /^no .* found$/i.test(error.message)) {
                return [];
            }
            throw error;
        }
    }
}

function byName(left: { name: string }, right: { name: string }): number {
    return left.name.localeCompare(right.name);
}
