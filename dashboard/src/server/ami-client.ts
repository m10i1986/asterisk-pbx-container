import { EventEmitter } from "node:events";
import net from "node:net";

import { type AmiMessage, AmiParser, serializeAction } from "./ami-parser.ts";

export type AmiOptions = {
    host: string;
    port: number;
    username: string;
    secret: string;
};

// 1 アクションの結果 (応答 + EventList で返るイベント群)
export type AmiResult = {
    response: AmiMessage;
    events: AmiMessage[];
};

type PendingAction = {
    resolve: (result: AmiResult) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
    response?: AmiMessage;
    events: AmiMessage[];
};

const ACTION_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 30_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

type AmiClientEvents = {
    connected: [];
    disconnected: [reason: string];
    event: [message: AmiMessage];
};

/**
 * Asterisk Manager Interface (AMI) クライアント
 * 切断時は指数バックオフで自動再接続する
 */
export class AmiClient extends EventEmitter<AmiClientEvents> {
    private socket?: net.Socket;
    private parser = new AmiParser();
    private pendings: Map<string, PendingAction> = new Map();
    private actionCounter = 0;
    private reconnectDelayMs = RECONNECT_MIN_MS;
    private reconnectTimer?: NodeJS.Timeout;
    private pingTimer?: NodeJS.Timeout;
    private isStopped = false;
    private isLoggedIn = false;

    constructor(private readonly options: AmiOptions) {
        super();
    }

    get isConnected(): boolean {
        return this.isLoggedIn;
    }

    start(): void {
        this.isStopped = false;
        this.connect();
    }

    stop(): void {
        this.isStopped = true;
        clearTimeout(this.reconnectTimer);
        this.socket?.destroy();
    }

    /**
     * アクションを送信し、結果が揃うまで待つ
     *
     * @param action - アクション名 (例: CoreShowChannels)
     * @param params - 追加パラメータ
     * @throws {Error} 未接続・タイムアウト・Error 応答のとき
     */
    async send(action: string, params: Record<string, string> = {}): Promise<AmiResult> {
        return this.sendRaw(action, params, true);
    }

    private sendRaw(action: string, params: Record<string, string>, isLoginRequired: boolean): Promise<AmiResult> {
        const socket = this.socket;
        if (socket == null || socket.destroyed || (isLoginRequired && !this.isLoggedIn)) {
            return Promise.reject(new Error("AMI is not connected"));
        }
        this.actionCounter += 1;
        const actionId = String(this.actionCounter);
        return new Promise<AmiResult>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendings.delete(actionId);
                reject(new Error(`AMI action timeout: ${action}`));
            }, ACTION_TIMEOUT_MS);
            this.pendings.set(actionId, { resolve, reject, timer, events: [] });
            try {
                socket.write(serializeAction({ Action: action, ActionID: actionId, ...params }));
            } catch (error: unknown) {
                clearTimeout(timer);
                this.pendings.delete(actionId);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    private connect(): void {
        if (this.isStopped) {
            return;
        }
        this.parser = new AmiParser();
        const socket = net.connect({ host: this.options.host, port: this.options.port });
        this.socket = socket;
        socket.setEncoding("utf8");
        socket.setNoDelay(true);

        socket.on("connect", () => {
            this.login().catch((error: unknown) => {
                socket.destroy(error instanceof Error ? error : new Error(String(error)));
            });
        });
        socket.on("data", (chunk: string) => {
            try {
                for (const message of this.parser.push(chunk)) {
                    this.handleMessage(message);
                }
            } catch (error: unknown) {
                socket.destroy(error instanceof Error ? error : new Error(String(error)));
            }
        });
        // error の後に close が必ず発生するため、再接続は close でのみ行う
        let lastError = "closed";
        socket.on("error", (error) => {
            lastError = error.message;
        });
        socket.on("close", () => {
            this.handleClose(lastError);
        });
    }

    private async login(): Promise<void> {
        // Events: on を明示し、必要なイベントを受け取る
        await this.sendRaw(
            "Login",
            { Username: this.options.username, Secret: this.options.secret, Events: "on" },
            false,
        );
        this.isLoggedIn = true;
        this.reconnectDelayMs = RECONNECT_MIN_MS;
        this.pingTimer = setInterval(() => {
            this.send("Ping").catch(() => {
                // 応答が無い接続は破棄して再接続へ移る
                this.socket?.destroy();
            });
        }, PING_INTERVAL_MS);
        this.emit("connected");
    }

    private handleMessage(message: AmiMessage): void {
        const actionId = message.ActionID;
        const pending = actionId == null ? undefined : this.pendings.get(actionId);

        if (pending != null && actionId != null) {
            this.handleActionMessage(actionId, pending, message);
            return;
        }
        if (message.Event != null) {
            this.emit("event", message);
        }
    }

    private handleActionMessage(actionId: string, pending: PendingAction, message: AmiMessage): void {
        if (message.Response != null) {
            if (message.Response === "Error") {
                this.settle(actionId, pending, new Error(message.Message ?? "AMI error"));
                return;
            }
            pending.response = message;
            // EventList を伴わない応答は、この時点で完了
            if (message.EventList !== "start") {
                this.settle(actionId, pending);
            }
            return;
        }
        // EventList の終端イベント
        if (message.EventList === "Complete") {
            this.settle(actionId, pending);
            return;
        }
        pending.events.push(message);
    }

    private settle(actionId: string, pending: PendingAction, error?: Error): void {
        clearTimeout(pending.timer);
        this.pendings.delete(actionId);
        if (error != null) {
            pending.reject(error);
            return;
        }
        pending.resolve({ response: pending.response ?? {}, events: pending.events });
    }

    private handleClose(reason: string): void {
        this.isLoggedIn = false;
        clearInterval(this.pingTimer);
        for (const [actionId, pending] of this.pendings) {
            this.settle(actionId, pending, new Error("AMI connection closed"));
        }
        this.emit("disconnected", reason);
        if (this.isStopped) {
            return;
        }
        this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelayMs);
        this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, RECONNECT_MAX_MS);
    }
}
