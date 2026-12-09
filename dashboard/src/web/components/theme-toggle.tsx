import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useTheme } from "@/hooks/use-theme";
import type { Theme } from "@/lib/theme";

type ThemeOption = {
    label: string;
    icon: ReactNode;
    // クリックしたときに切り替わる次のテーマ
    next: Theme;
};

// OS に合わせる → ライト → ダーク → OS に合わせる の順に切り替える
const OPTIONS: Record<Theme, ThemeOption> = {
    system: { label: "OS に合わせる", icon: <Monitor />, next: "light" },
    light: { label: "ライト", icon: <Sun />, next: "dark" },
    dark: { label: "ダーク", icon: <Moon />, next: "system" },
};

export function ThemeToggle() {
    const { theme, setTheme } = useTheme();
    const current = OPTIONS[theme];
    const next = OPTIONS[current.next];
    return (
        <Button
            variant="outline"
            size="icon-sm"
            aria-label={`テーマ: ${current.label} (クリックで ${next.label} に切り替え)`}
            title={`クリックで ${next.label} に切り替え`}
            onClick={() => setTheme(current.next)}
        >
            {current.icon}
        </Button>
    );
}
