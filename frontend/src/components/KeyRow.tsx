import { useState, type ReactNode } from "react";
import { Badge, Button, CopyButton } from "./ui";

/**
 * One of a project's two keys (Settings, guided setup): its name, what it is for, the key
 * (a secret one hidden until "Show"), Copy, and an optional action such as Rotate.
 */
export function KeyRow({
  label,
  tag,
  hint,
  value,
  secret = false,
  action,
}: {
  label: string;
  tag: string;
  hint: ReactNode;
  value: string;
  secret?: boolean;
  action?: ReactNode;
}) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <Badge className={secret ? "bg-warning/10 text-warning ring-warning/25" : "bg-brand/10 text-brand ring-brand/20"}>{tag}</Badge>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-muted/50 px-3 py-2 font-mono text-[13px] text-foreground">
          {shown ? value : `${value.slice(0, 7)}${"•".repeat(20)}${value.slice(-4)}`}
        </code>
        <div className="flex gap-2">
          {secret && <Button onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button>}
          <CopyButton text={value} />
          {action}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
