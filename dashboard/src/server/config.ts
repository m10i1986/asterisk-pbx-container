import { readFileSync } from "node:fs";

export type Config = {
    // 待受アドレス (常に 127.0.0.1 を含む。0.0.0.0 のときはそれ単独)
    bind: string[];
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

// IPv4 アドレスまたはホスト名 (RFC 1123)。IPv6 とポート・スキームの付いた値は受け付けない
const IPV4_PATTERN = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME_PATTERN = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

// 全インターフェースで待ち受ける指定。Host ヘッダとしては使われないため、許可 Host には加えない
const WILDCARD_BIND = "0.0.0.0";
const LOOPBACK = "127.0.0.1";

/**
 * IPv4 アドレスまたはホスト名を検証し、小文字へ正規化する
 *
 * @throws {Error} 不正な値のとき
 */
function parseHost(text: string, name: string): string {
    const value = text.trim().toLowerCase();
    // 最後のラベルが数字だけの値 (1.2.3 など) は IPv4 の省略表記と紛らわしいため、ホスト名として扱わない
    const isHostname = HOSTNAME_PATTERN.test(value) && !/\.\d+$/.test(value) && !/^\d+$/.test(value);
    if (!IPV4_PATTERN.test(value) && !isHostname) {
        throw new Error(`${name} must be an IPv4 address or a hostname: ${text}`);
    }
    return value;
}

function parseHostList(text: string | undefined, name: string): string[] {
    if (text == null || text.trim() === "") {
        return [];
    }
    return text.split(",").map((item) => parseHost(item, name));
}

/** ブラウザが送る Host ヘッダの値 (80 番ポートでは、ポートが省略される) */
function hostHeaderValues(host: string, port: number): string[] {
    return port === 80 ? [host, `${host}:${port}`] : [`${host}:${port}`];
}

/**
 * 待受アドレスの一覧を求める (カンマ区切り)。127.0.0.1 は常に含める。
 * 0.0.0.0 は他のアドレスを含むため、指定があればそれ単独にする (併用するとポートが衝突する)
 */
function resolveBind(text: string | undefined, name: string): string[] {
    const specified = parseHostList(text, name);
    if (specified.includes(WILDCARD_BIND)) {
        return [WILDCARD_BIND];
    }
    return [...new Set([LOOPBACK, ...specified])];
}

/**
 * 環境変数から設定を読み込む
 *
 * @throws {Error} 必須の設定が無い、または不正なとき
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    const port = parsePort(env.DASHBOARD_PORT, DEFAULT_PORT, "DASHBOARD_PORT");
    // 認証が無いため、既定は 127.0.0.1 のみ。外部へ公開するときだけ DASHBOARD_BIND / DASHBOARD_ALLOWED_HOSTS で明示する
    const bind = resolveBind(env.DASHBOARD_BIND, "DASHBOARD_BIND");
    // DNS rebinding 対策の許可 Host。localhost のほか、待受アドレスと、追加指定 (別名・DNS 名など) を許可する
    const extraHosts = [
        ...bind.filter((host) => host !== WILDCARD_BIND),
        ...parseHostList(env.DASHBOARD_ALLOWED_HOSTS, "DASHBOARD_ALLOWED_HOSTS"),
    ];
    const allowedHosts = [
        ...new Set([
            ...["localhost", "127.0.0.1"].flatMap((host) => hostHeaderValues(host, port)),
            `[::1]:${port}`,
            ...extraHosts.flatMap((host) => hostHeaderValues(host, port)),
        ]),
    ];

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
        mp3Dir: env.MEDIA_MP3_DIR ?? "/opt/asterisk/workspace/mp3",
        faxDir: env.MEDIA_FAX_DIR ?? "/opt/asterisk/workspace/tmp",
        allowedHosts,
    };
}
