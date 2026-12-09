// AMI のストリームを「空行区切りのメッセージ」へ分解するパーサ

export type AmiMessage = Record<string, string>;

// 1 メッセージの上限 (異常入力でメモリを使い切らないため)
const MAX_BUFFER_BYTES = 1024 * 1024;

export class AmiParser {
    private buffer = "";
    private isBannerConsumed = false;

    /**
     * ストリームの断片を投入し、完成したメッセージを返す
     *
     * @param chunk - 受信した文字列
     * @returns 完成したメッセージ (未完成の断片は内部に保持)
     * @throws {Error} バッファが上限を超えたとき
     */
    push(chunk: string): AmiMessage[] {
        this.buffer += chunk;
        if (this.buffer.length > MAX_BUFFER_BYTES) {
            throw new Error("AMI message too large");
        }

        // 先頭行は "Asterisk Call Manager/x.y.z" のバナー (メッセージではない)
        if (!this.isBannerConsumed) {
            const lineEnd = this.buffer.indexOf("\r\n");
            if (lineEnd < 0) {
                return [];
            }
            this.buffer = this.buffer.slice(lineEnd + 2);
            this.isBannerConsumed = true;
        }

        const messages: AmiMessage[] = [];
        for (;;) {
            const end = this.buffer.indexOf("\r\n\r\n");
            if (end < 0) {
                break;
            }
            const block = this.buffer.slice(0, end);
            this.buffer = this.buffer.slice(end + 4);
            const message = parseBlock(block);
            if (Object.keys(message).length > 0) {
                messages.push(message);
            }
        }
        return messages;
    }
}

/**
 * "Key: Value" 行の並びをオブジェクトへ変換する
 *
 * @param block - 空行を含まない 1 メッセージ分のテキスト
 */
export function parseBlock(block: string): AmiMessage {
    const message: AmiMessage = {};
    for (const line of block.split("\r\n")) {
        const separator = line.indexOf(":");
        if (separator <= 0) {
            continue;
        }
        const key = line.slice(0, separator).trim();
        // 同じキーが複数ある場合は最後の値を採用する
        message[key] = line.slice(separator + 1).trim();
    }
    return message;
}

/**
 * アクションを AMI のワイヤ形式へ変換する
 * 値に改行が含まれるとコマンド注入になるため拒否する
 *
 * @throws {Error} キーまたは値に改行・コロンが不正に含まれるとき
 */
export function serializeAction(fields: Record<string, string>): string {
    let text = "";
    for (const [key, value] of Object.entries(fields)) {
        if (/[\r\n:]/.test(key) || /[\r\n]/.test(value)) {
            throw new Error(`Invalid AMI field: ${key}`);
        }
        text += `${key}: ${value}\r\n`;
    }
    return `${text}\r\n`;
}
