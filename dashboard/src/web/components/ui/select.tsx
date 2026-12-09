import type * as React from "react";

import { cn } from "@/lib/utils";

// ブラウザ標準の <select> を shadcn/ui の見た目に合わせたもの (モバイルでも OS 標準の操作になる)
function Select({ className, ...props }: React.ComponentProps<"select">) {
    return (
        <select
            data-slot="select"
            className={cn(
                "h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 md:text-sm",
                className,
            )}
            {...props}
        />
    );
}

export { Select };
