import { Badge } from "@/components/ui/badge";

type BadgeVariant = "success" | "warning" | "destructive" | "secondary";

// 状態名 → バッジの色 (未知の状態は secondary)
const REGISTRATION_VARIANTS: Record<string, BadgeVariant> = {
    Registered: "success",
    Unregistered: "warning",
    Rejected: "destructive",
};

const DEVICE_VARIANTS: Record<string, BadgeVariant> = {
    "Not in use": "success",
    "In use": "warning",
    Busy: "warning",
    Ringing: "warning",
    Unavailable: "destructive",
    Invalid: "destructive",
};

export function RegistrationBadge({ status }: { status: string }) {
    return <Badge variant={REGISTRATION_VARIANTS[status] ?? "secondary"}>{status}</Badge>;
}

export function DeviceBadge({ state }: { state: string }) {
    return <Badge variant={DEVICE_VARIANTS[state] ?? "secondary"}>{state}</Badge>;
}

export function CallStateBadge({ state }: { state: string }) {
    return <Badge variant={state === "Up" ? "success" : "warning"}>{state}</Badge>;
}

export function ConnectionBadge({ label, isOk }: { label: string; isOk: boolean }) {
    return <Badge variant={isOk ? "success" : "destructive"}>{`${label} ${isOk ? "接続中" : "切断"}`}</Badge>;
}
