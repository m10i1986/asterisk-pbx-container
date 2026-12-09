import { useEffect, useState } from "react";

import type { DashboardState, ServerMessage } from "../../shared/types.ts";

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 15_000;

export type DashboardConnection = {
    state?: DashboardState;
    // スナップショットを受信した時刻 (経過秒の補正に使う)
    receivedAtMs: number;
    isSocketOpen: boolean;
};

/**
 * WebSocket (/ws) でサーバの状態を購読する 切断時は指数バックオフで再接続する
 */
export function useDashboard(): DashboardConnection {
    const [connection, setConnection] = useState<DashboardConnection>({ receivedAtMs: 0, isSocketOpen: false });

    useEffect(() => {
        let socket: WebSocket | undefined;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        let delayMs = RECONNECT_MIN_MS;
        let isDisposed = false;

        function connect(): void {
            const scheme = location.protocol === "https:" ? "wss" : "ws";
            const current = new WebSocket(`${scheme}://${location.host}/ws`);
            socket = current;
            current.addEventListener("open", () => {
                delayMs = RECONNECT_MIN_MS;
                setConnection((previous) => ({ ...previous, isSocketOpen: true }));
            });
            current.addEventListener("message", (event: MessageEvent<unknown>) => {
                if (typeof event.data !== "string") {
                    return;
                }
                // サーバ由来の JSON なので ServerMessage として扱う
                const message = JSON.parse(event.data) as ServerMessage;
                if (message.type === "snapshot") {
                    setConnection({ state: message.state, receivedAtMs: Date.now(), isSocketOpen: true });
                }
            });
            current.addEventListener("close", () => {
                setConnection((previous) => ({ ...previous, isSocketOpen: false }));
                if (isDisposed) {
                    return;
                }
                retryTimer = setTimeout(connect, delayMs);
                delayMs = Math.min(delayMs * 2, RECONNECT_MAX_MS);
            });
        }

        connect();
        return () => {
            isDisposed = true;
            clearTimeout(retryTimer);
            socket?.close();
        };
    }, []);

    return connection;
}
