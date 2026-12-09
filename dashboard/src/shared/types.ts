// サーバとブラウザで共有する型 (AMI の生データは含めず、表示に必要な項目だけを持つ)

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
