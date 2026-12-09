// "system" は OS の設定に追従する
export type Theme = "system" | "light" | "dark";

const STORAGE_KEY = "dashboard-theme";
const THEMES: readonly Theme[] = ["system", "light", "dark"];

/**
 * 保存済みのテーマを返す (未保存・不正値・保存不可の環境では "system")
 */
export function readStoredTheme(): Theme {
    try {
        const value = localStorage.getItem(STORAGE_KEY);
        return THEMES.find((theme) => theme === value) ?? "system";
    } catch {
        // プライベートブラウズ等で localStorage が使えない場合
        return "system";
    }
}

export function storeTheme(theme: Theme): void {
    try {
        localStorage.setItem(STORAGE_KEY, theme);
    } catch {
        // 保存できなくても、現在の画面には反映する
    }
}

/**
 * テーマを <html> の dark クラスへ反映する
 */
export function applyTheme(theme: Theme): void {
    const isDark =
        theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", isDark);
}
