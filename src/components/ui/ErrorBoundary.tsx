import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';
import { recordClientEvent } from '../../services/monitoring/clientMonitor';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly scopeLabel?: string;
  readonly onResetHome?: () => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected interface error occurred.',
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    recordClientEvent('error', 'app_error', error.message || 'Render error', {
      scope: this.props.scopeLabel ?? 'app',
      componentStackHead: info.componentStack?.split('\n').slice(0, 3).join(' | '),
    });
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReturnHome = (): void => {
    this.setState({ hasError: false, message: '' });
    this.props.onResetHome?.();
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="mx-auto my-10 flex max-w-lg flex-col items-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-7 text-center shadow-xl"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/10 text-amber-300">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <h2 className="mt-4 font-display text-[19px] font-semibold text-[var(--text-primary)]">
          Something went wrong in {this.props.scopeLabel ?? 'Unified Music'}
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          This screen encountered an unexpected error. Your playlists, preferences, and playback
          queue remain safe.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Try Again</span>
          </button>
          {this.props.onResetHome && (
            <button
              type="button"
              onClick={this.handleReturnHome}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
            >
              <Home className="h-4 w-4" />
              <span>Return Home</span>
            </button>
          )}
        </div>
      </div>
    );
  }
}
