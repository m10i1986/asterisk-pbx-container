import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CLI_TIMEOUT_MS = 5000;

// 例: " 125401/sip:example.com   125401   Registered   (exp. 1575s)"
// 登録済み以外の行には "(exp. ...)" が無いため一致しない
const ROW_PATTERN = /^\s*(.+?)\/(sips?:\S+)\s+\S+\s+\S+\s+\(exp\. (\d+)s\)\s*$/;

/**
 * `pjsip show registrations` の出力から、登録名ごとの次回更新までの秒数を取り出す
 */
export function parseRegistrationExpiries(output: string): Map<string, number> {
    const expiries: Map<string, number> = new Map();
    for (const line of output.split("\n")) {
        const match = ROW_PATTERN.exec(line);
        const name = match?.[1];
        const seconds = match?.[3];
        if (name != null && seconds != null) {
            expiries.set(name, Number(seconds));
        }
    }
    return expiries;
}

/**
 * Asterisk CLI から次回更新までの秒数を取得する
 *
 * AMI の OutboundRegistrationDetail.NextReg は登録済みでも常に 0 を返すため、CLI の値を使う
 * 引数は固定で、シェルは経由しない 失敗時は空の Map を返す (表示は "-" になる)
 */
export async function readRegistrationExpiries(): Promise<Map<string, number>> {
    try {
        const { stdout } = await execFileAsync("asterisk", ["-rx", "pjsip show registrations"], {
            timeout: CLI_TIMEOUT_MS,
        });
        return parseRegistrationExpiries(stdout);
    } catch {
        return new Map();
    }
}
