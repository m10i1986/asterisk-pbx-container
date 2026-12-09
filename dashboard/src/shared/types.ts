// サーバとブラウザで共有する型 (AMI の生データは含めず、表示に必要な項目だけを持つ)

import type { CallFunctionId } from "./call-functions.ts";

// アウトバウンド登録 (type=registration) の状態
export type Registration = {
    // 登録オブジェクト名
    name: string;
    // 登録先サーバ URI
    serverUri: string;
    // 登録状態 (Registered / Unregistered / Rejected など)
    status: string;
    // 次回登録までの秒数
    nextRegistrationSec?: number;
};

// 端末が登録した連絡先 (AOR の contact)
export type Contact = {
    endpoint: string;
    uri: string;
    // Reachable / Unreachable / NonQualified など
    status: string;
    // 往復遅延 (ミリ秒)
    roundTripMs?: number;
    userAgent?: string;
};

// PJSIP エンドポイント
export type Endpoint = {
    name: string;
    // Not in use / In use / Unavailable など
    deviceState: string;
    activeChannels: number;
    transport?: string;
};

// 通話を構成するチャネル
export type CallChannel = {
    channel: string;
    state: string;
    callerIdNumber: string;
    callerIdName: string;
    connectedNumber: string;
    connectedName: string;
    exten: string;
    // 実行中のダイヤルプランのコンテキスト (着信中かどうかの判定に使う)
    context: string;
    application: string;
    // 取得時点の継続秒数
    durationSec: number;
};

// 同一 Linkedid のチャネルをまとめた通話
export type Call = {
    id: string;
    durationSec: number;
    channels: CallChannel[];
};

export type CoreInfo = {
    version?: string;
    // 起動からの秒数ではなく起動日時 (エポックミリ秒) を保持する
    startedAtMs?: number;
    currentCalls?: number;
};

export type DashboardState = {
    // サーバがこの状態を生成した時刻 (エポックミリ秒)
    generatedAtMs: number;
    // AMI へ接続できているか
    isAmiConnected: boolean;
    // 直近のエラー (接続失敗など)
    lastError?: string;
    core: CoreInfo;
    registrations: Registration[];
    contacts: Contact[];
    endpoints: Endpoint[];
    calls: Call[];
};

// サーバ → ブラウザ
export type ServerMessage = { type: "snapshot"; state: DashboardState };

// ブラウザ → サーバ: 発信の依頼 (コンテキスト名などはサーバが機能 ID から決める)
export type OriginateRequest = {
    endpoint: string;
    function: CallFunctionId;
    destination: string;
    // 機能がファイルを必要とするときの、拡張子を除いたファイル名
    media?: string;
};

// サーバ → ブラウザ: 発信の結果 (ok=false のときも message に理由を入れる)
export type OriginateResponseBody = {
    ok: boolean;
    message: string;
};

// ブラウザ → サーバ: 着信中のチャネルへ SIP 応答コードを返す依頼
export type RespondRequest = {
    // 通話状況に表示しているチャネル名 (サーバが現在の状態と完全一致で照合する)
    channel: string;
    // 100〜699 (送れるコードはサーバが決める)
    code: number;
    // 302 のときの転送先 SIP URI
    target?: string;
};

// ブラウザ → サーバ: 通話の切断依頼 (通話を構成する全チャネルを切断する)
export type HangupRequest = {
    callId: string;
};

// 選択できるファイル (拡張子を除いた名前)
export type MediaFiles = {
    mp3: string[];
    tiff: string[];
};
