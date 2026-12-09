import { useCallback, useEffect, useState } from "react";

import { applyTheme, readStoredTheme, storeTheme, type Theme } from "@/lib/theme";

export type ThemeControl = {
    theme: Theme;
    setTheme: (theme: Theme) => void;
};

/**
 * テーマ (ライト / ダーク / OS に合わせる) を管理する 選択はブラウザに保存する
 */
export function useTheme(): ThemeControl {
    const [theme, setThemeState] = useState<Theme>(readStoredTheme);

    useEffect(() => {
        applyTheme(theme);
        if (theme !== "system") {
            return;
        }
        // OS 側の設定変更に追従する
        const query = window.matchMedia("(prefers-color-scheme: dark)");
        const handleChange = (): void => applyTheme("system");
        query.addEventListener("change", handleChange);
        return () => query.removeEventListener("change", handleChange);
    }, [theme]);

    const setTheme = useCallback((next: Theme) => {
        storeTheme(next);
        setThemeState(next);
    }, []);

    return { theme, setTheme };
}
