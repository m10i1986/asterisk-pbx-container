// 発信機能の定義 (サーバの検証とブラウザの入力補助で共有する)
// 実際のコンテキスト名や変数はサーバ側 (originate.ts) だけが持つ。ブラウザは機能 ID しか送らない

// 機能が必要とするファイルの種類
export type MediaKind = "mp3" | "tiff" | "none";

export type CallFunctionId = "mp3" | "fax" | "external";

export type CallFunctionDefinition = {
    id: CallFunctionId;
    label: string;
    description: string;
    media: MediaKind;
};

export const CALL_FUNCTIONS: readonly CallFunctionDefinition[] = [
    {
        id: "mp3",
        label: "MP3 再生",
        description: "発信して応答後に MP3 を再生します (func_mp3_ncs)",
        media: "mp3",
    },
    {
        id: "fax",
        label: "FAX 送信",
        description: "発信して応答後に TIFF を FAX 送信します (func_send_fax)",
        media: "tiff",
    },
    {
        id: "external",
        label: "外部通話 (DTMF 送出)",
        description: "発信して応答後に DTMF を送出します (func_external_call)",
        media: "none",
    },
];

// 発信先: 数字のみ (チャネル文字列 PJSIP/<番号>@<エンドポイント> へ埋め込むため、記号は一切許可しない)
// 2 桁以上: ダイヤルプランの _X. は 2 文字以上に一致するため、1 桁だと応答後に拡張が無く切れてしまう
export const DESTINATION_PATTERN = /^[0-9]{2,20}$/;

// ファイル名 (拡張子なし): ダイヤルプランの System() / 変数展開へ渡るため、シェルの特殊文字を許可しない
export const MEDIA_NAME_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

// エンドポイント名 (実在確認とは別の、形式だけの検査)
export const ENDPOINT_NAME_PATTERN = /^[A-Za-z0-9._@-]{1,64}$/;

// 発信元として選べないエンドポイント (未登録端末の受け皿で、発信先を持たない)
export const NON_DIALABLE_ENDPOINTS: readonly string[] = ["anonymous"];

export function findCallFunction(id: string): CallFunctionDefinition | undefined {
    return CALL_FUNCTIONS.find((candidate) => candidate.id === id);
}
