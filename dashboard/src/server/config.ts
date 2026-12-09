import { readFileSync } from "node:fs";

export type Config = {
    bind: string;
    port: number;
    amiHost: string;
    amiPort: number;
    amiUser: string;
    amiSecret: string;
    // 発信で選べる MP3 / FAX (TIFF) の置き場
    mp3Dir: string;
    faxDir: string;
    // Host / Origin として許可する値
    allowedHosts: string[];
};

const DEFAULT_PORT = 8181;
const DEFAULT_AMI_PORT = 5038;

function parsePort(text: string | undefined, fallback: number, name: string): number {
    if (text == null || text === "") {
        return fallback;
    }
    const value = Number(text);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error(`${name} is invalid: ${text}`);
    }
    return value;
}

/**
 * 環境変数から設定を読み込む
 *
 * @throws {Error} 必須の設定が無い、または不正なとき
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    const port = parsePort(env.DASHBOARD_PORT, DEFAULT_PORT, "DASHBOARD_PORT");
    // localhost 以外へ公開しないため、既定は 127.0.0.1 固定
    const bind = env.DASHBOARD_BIND ?? "127.0.0.1";

    const secretFile = env.AMI_SECRET_FILE;
    const amiSecret = secretFile == null ? env.AMI_SECRET : readFileSync(secretFile, "utf8").trim();
    if (amiSecret == null || amiSecret === "") {
        throw new Error("AMI_SECRET (or AMI_SECRET_FILE) is required");
    }

    return {
        bind,
        port,
        amiHost: env.AMI_HOST ?? "127.0.0.1",
        amiPort: parsePort(env.AMI_PORT, DEFAULT_AMI_PORT, "AMI_PORT"),
        amiUser: env.AMI_USER ?? "dashboard",
        amiSecret,
        // ダイヤルプランが参照するパスと一致させる (conf/extensions.conf)
        mp3Dir: env.MEDIA_MP3_DIR ?? "/opt/asterisk/workspace/mp3/NCS",
        faxDir: env.MEDIA_FAX_DIR ?? "/opt/asterisk/workspace/tmp",
        allowedHosts: [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`],
    };
}
