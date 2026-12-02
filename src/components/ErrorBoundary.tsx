import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
    window.sagentAPI?.crashLog?.('renderer', error.message, `${error.stack ?? ''}${errorInfo.componentStack ?? ''}`);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            height: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: '#0f1115',
            color: '#f8fafc',
            padding: '24px',
            fontFamily: 'Inter, sans-serif',
          }}
        >
          <div
            style={{
              background: 'rgba(244, 63, 94, 0.1)',
              border: '1px solid rgba(244, 63, 94, 0.3)',
              borderRadius: '16px',
              padding: '32px',
              maxWidth: '600px',
              width: '100%',
            }}
          >
            <h2 style={{ color: '#f43f5e', marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>⚠️</span> {t('Sagent Çöktü')}
            </h2>
            <p style={{ color: '#94a3b8', lineHeight: 1.6 }}>
              {t('Arayüz yüklenirken beklenmeyen bir hata oluştu. Lütfen geliştirici araçlarını (Console) kontrol edin.')}
            </p>
            <div
              style={{
                background: 'rgba(0,0,0,0.3)',
                padding: '16px',
                borderRadius: '8px',
                marginTop: '16px',
                overflow: 'auto',
                maxHeight: '200px',
                fontSize: '13px',
                fontFamily: 'monospace',
                color: '#f43f5e',
              }}
            >
              {this.state.error?.toString()}
            </div>
            <button
              onClick={() => window.location.reload()}
              style={{
                background: '#f43f5e',
                color: 'white',
                border: 'none',
                padding: '10px 24px',
                borderRadius: '8px',
                marginTop: '24px',
                cursor: 'pointer',
                fontWeight: 600,
                width: '100%',
                boxShadow: '0 4px 12px rgba(244, 63, 94, 0.3)',
              }}
            >
              {t('Uygulamayı Yeniden Başlat')}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
