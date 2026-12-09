import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// ブラウザ側 (React + Tailwind + shadcn/ui) のビルド設定。出力先は dist/web
export default defineConfig({
    root: path.join(import.meta.dirname, "src/web"),
    plugins: [react(), tailwindcss()],
    resolve: {
        alias: {
            "@": path.join(import.meta.dirname, "src/web"),
        },
    },
    build: {
        outDir: path.join(import.meta.dirname, "dist/web"),
        emptyOutDir: true,
    },
    server: {
        // 開発時 (pnpm dev) は WebSocket をコンテナ内ダッシュボードへ中継する
        proxy: {
            "/ws": { target: "ws://127.0.0.1:8181", ws: true },
        },
    },
});
