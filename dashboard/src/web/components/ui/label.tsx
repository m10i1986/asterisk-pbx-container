import type * as React from "react";

import { cn } from "@/lib/utils";

function Label({ className, ...props }: React.ComponentProps<"label">) {
    return (
        // biome-ignore lint/a11y/noLabelWithoutControl: htmlFor は呼び出し側で指定する
        <label data-slot="label" className={cn("font-medium text-sm leading-none", className)} {...props} />
    );
}

export { Label };
