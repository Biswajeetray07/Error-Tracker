// Shared Tailwind class strings (kept out of component files so React Fast
// Refresh keeps working: component files should only export components).

export const inputClass =
  "block w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs placeholder:text-faint focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20 disabled:bg-muted";

export const selectClass =
  "rounded-md border border-input bg-card px-2.5 py-1.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20";

export const labelClass = "mb-1.5 block text-sm font-medium text-foreground";

// Tables (admin lists): same header, cell padding and row lines everywhere
export const theadClass = "border-b border-border bg-muted/40 text-left";
export const thClass = "h-10 px-4 text-xs font-medium whitespace-nowrap text-muted-foreground";
export const tdClass = "px-4 py-3 align-middle";
export const tbodyClass = "divide-y divide-border/60 [&>tr]:transition-colors [&>tr:hover]:bg-muted/30";
