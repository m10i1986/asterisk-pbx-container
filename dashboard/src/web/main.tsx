import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app.tsx";
import "./index.css";
import { applyTheme, readStoredTheme } from "./lib/theme.ts";

// 初回描画前にテーマを反映して、ちらつきを抑える (以降は useTheme が管理する)
applyTheme(readStoredTheme());

const rootElement = document.getElementById("root");
if (rootElement == null) {
    throw new Error("#root not found");
}
createRoot(rootElement).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
