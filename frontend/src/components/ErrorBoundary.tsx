import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * If a page throws while rendering, React would otherwise unmount the whole
 * app (a blank screen). This shows the error instead and keeps the header,
 * so you can still navigate away. Layout gives it a new `key` per URL, so
 * going to another page clears the error.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Dashboard page crashed:", error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
        <p className="font-semibold">This page crashed.</p>
        <p className="mt-1 font-mono text-xs wrap-break-word">{error.message}</p>
        <p className="mt-2 text-danger">Details are in the browser console (F12). Reload the page to try again.</p>
      </div>
    );
  }
}
