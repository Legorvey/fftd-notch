import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  inline?: boolean;
  locale?: 'id' | 'en';
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: import.meta.env.DEV && error.message ? error.message : '',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details are captured in state for user recovery.
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      const isEn = this.props.locale === 'en';
      const displayMsg =
        this.state.message ||
        (isEn
          ? 'An error occurred while rendering this view. Try reloading.'
          : 'Terjadi kesalahan saat menampilkan komponen. Coba muat ulang tampilan.');
      const content = (
        <div className="status-banner status-banner-error" role="alert">
          <span className="status-prefix">{isEn ? 'ERROR' : 'GALAT'}</span>
          <div>
            <strong>
              {isEn ? 'Something went wrong in this view.' : 'Aplikasi mengalami kesalahan tampilan.'}
            </strong>
            <p style={{ margin: '0.35rem 0 0.75rem' }}>{displayMsg}</p>
            <button type="button" className="btn btn-primary" onClick={this.handleReset}>
              {isEn ? 'Reload view' : 'Muat ulang tampilan'}
            </button>
          </div>
        </div>
      );
      if (this.props.inline) return content;
      return (
        <main id="main-content" className="main-workspace">
          <div className="workspace-inner">{content}</div>
        </main>
      );
    }
    return this.props.children;
  }
}
