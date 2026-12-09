/**
 * 利用者の入力が不正、または実行できない状態のとき
 * status がそのまま HTTP ステータスになる
 */
export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
        this.name = "ApiError";
    }
}
