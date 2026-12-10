import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { CallsPanel } from "@/components/calls-panel";
import { EndpointsPanel } from "@/components/endpoints-panel";
import { FilesPanel } from "@/components/files-panel";
import { OriginatePanel } from "@/components/originate-panel";
import { RegistrationsPanel } from "@/components/registrations-panel";
import { ConnectionBadge } from "@/components/status-badge";
import { SummaryTiles } from "@/components/summary-tiles";
import { ThemeToggle } from "@/components/theme-toggle";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDashboard } from "@/hooks/use-dashboard";
import { useNow } from "@/hooks/use-now";

export function App() {
    const { state, receivedAtMs, isSocketOpen } = useDashboard();
    const now = useNow();
    const elapsedSec = receivedAtMs === 0 ? 0 : (now - receivedAtMs) / 1000;
    const [tab, setTab] = useState("dashboard");
    // ファイル管理で追加・削除するたびに増やし、発信パネルのファイル一覧を取り直させる
    const [filesRevision, setFilesRevision] = useState(0);

    const notices: string[] = [];
    if (!isSocketOpen) {
        notices.push("サーバとの接続が切れています。表示は最後に受信した内容です。再接続を試行中です");
    }
    if (state != null && !state.isAmiConnected) {
        notices.push("Asterisk (AMI) へ接続できていません。表示は最後に取得した内容です");
    }
    if (state?.lastError != null && state.isAmiConnected) {
        notices.push(`一部の取得に失敗しました: ${state.lastError}`);
    }

    return (
        <div className="min-h-screen">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-card px-5 py-3">
                <h1 className="font-semibold text-lg">Asterisk ダッシュボード</h1>
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs" aria-live="polite">
                    <ConnectionBadge label="WebSocket" isOk={isSocketOpen} />
                    <ConnectionBadge label="AMI" isOk={state?.isAmiConnected === true} />
                    <span>
                        最終更新 {state == null ? "-" : new Date(state.generatedAtMs).toLocaleTimeString("ja-JP")}
                    </span>
                    <ThemeToggle />
                </div>
            </header>
            <main className="mx-auto grid max-w-5xl gap-5 p-5">
                {notices.length > 0 && (
                    <Alert variant="destructive" role="alert">
                        <TriangleAlert />
                        <AlertDescription>{notices.join(" / ")}</AlertDescription>
                    </Alert>
                )}
                {/* 発信中の状態などを失わないよう、非表示のタブも破棄せず保持する */}
                <Tabs value={tab} onValueChange={setTab}>
                    <TabsList>
                        <TabsTrigger value="dashboard">ダッシュボード</TabsTrigger>
                        <TabsTrigger value="files">ファイル管理</TabsTrigger>
                    </TabsList>
                    <TabsContent value="dashboard" forceMount>
                        {state == null ? (
                            <p className="text-muted-foreground">サーバからの初回データを待っています…</p>
                        ) : (
                            <>
                                <SummaryTiles state={state} elapsedSec={elapsedSec} />
                                <RegistrationsPanel registrations={state.registrations} elapsedSec={elapsedSec} />
                                <CallsPanel
                                    calls={state.calls}
                                    elapsedSec={elapsedSec}
                                    isAmiConnected={state.isAmiConnected}
                                />
                                <OriginatePanel
                                    endpoints={state.endpoints}
                                    isAmiConnected={state.isAmiConnected}
                                    filesRevision={filesRevision}
                                />
                                <EndpointsPanel endpoints={state.endpoints} contacts={state.contacts} />
                            </>
                        )}
                    </TabsContent>
                    <TabsContent value="files" forceMount>
                        <FilesPanel
                            isActive={tab === "files"}
                            onChanged={() => setFilesRevision((revision) => revision + 1)}
                        />
                    </TabsContent>
                </Tabs>
            </main>
        </div>
    );
}
