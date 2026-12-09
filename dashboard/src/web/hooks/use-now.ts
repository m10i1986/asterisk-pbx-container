import { useEffect, useState } from "react";

/**
 * 一定間隔で現在時刻 (エポックミリ秒) を返す 経過時間やカウントダウンの再描画に使う
 */
export function useNow(intervalMs = 1000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs]);
    return now;
}
