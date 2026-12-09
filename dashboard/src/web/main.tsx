import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app.tsx";
import "./index.css";

// OS のダークモード設定に追従する
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function applyColorScheme(): void {
    document.documentElement.classList.toggle("dark", darkQuery.matches);
}
applyColorScheme();
darkQuery.addEventListener("change", applyColorScheme);

const rootElement = document.getElementById("root");
if (rootElement == null) {
    throw new Error("#root not found");
}
createRoot(rootElement).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
