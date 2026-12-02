import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';

// Çökme kaydı açıksa (Ayarlar → Ajan) yakalanmayan arayüz hataları da kaydedilir; kapalıysa ana süreç yok sayar.
window.addEventListener('error', e => window.sagentAPI?.crashLog?.('renderer', e.message, e.error?.stack));
window.addEventListener('unhandledrejection', e => window.sagentAPI?.crashLog?.('renderer-rejection', e.reason?.message ?? String(e.reason), e.reason?.stack));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
