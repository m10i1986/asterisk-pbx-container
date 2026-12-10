function pad(value: number): string {
    return String(value).padStart(2, "0");
}

/**
 * 秒数を HH:MM:SS へ整形する (負数は 0 として扱う)
 */
export function formatDuration(totalSeconds: number): string {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds % 60)}`;
}

/**
 * 稼働時間を "N日 HH:MM:SS" へ整形する
 */
export function formatUptime(totalSeconds: number): string {
    const days = Math.floor(totalSeconds / 86400);
    const time = formatDuration(totalSeconds % 86400);
    return days > 0 ? `${days}日 ${time}` : time;
}

/**
 * 番号と名前を "番号 (名前)" へ整形する (どちらも無ければ "-")
 */
export function describeParty(number: string, name: string): string {
    if (number === "" && name === "") {
        return "-";
    }
    return name === "" ? number : `${number} (${name})`;
}

/**
 * バイト数を "1.5 MB" のような表記へ整形する
 */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    const units = ["KB", "MB", "GB"];
    let value = bytes / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${value.toFixed(value < 10 ? 1 : 0)} ${units[index]}`;
}
