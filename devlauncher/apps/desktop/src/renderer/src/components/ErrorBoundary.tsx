import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null, errorInfo: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ errorInfo });
    console.error('runmyrepo render error:', error, errorInfo);
  }

  render(): ReactNode {
    if (this.state.hasError && this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            fontFamily: 'system-ui, sans-serif',
            background: 'rgb(24, 24, 28)',
            color: 'rgb(241, 245, 249)',
            minHeight: '100vh',
          }}
        >
          <h1 style={{ fontSize: 18, marginBottom: 8 }}>Something went wrong</h1>
          <pre
            style={{
              background: 'rgba(239, 68, 68, 0.15)',
              padding: 12,
              borderRadius: 8,
              overflow: 'auto',
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            {this.state.error.message}
          </pre>
          {this.state.errorInfo?.componentStack && (
            <details style={{ fontSize: 11, color: 'rgb(148, 163, 184)' }}>
              <summary>Component stack</summary>
              <pre style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>
                {this.state.errorInfo.componentStack}
              </pre>
            </details>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
