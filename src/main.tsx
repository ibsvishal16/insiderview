import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { useAppStore } from './store/useAppStore';
import { initRendererFrameCap } from './utils/frameRateLimiter';
import './styles/globals.css';
import './styles/aura.css';

if (typeof window !== 'undefined') {
  (window as any).useAppStore = useAppStore;
  initRendererFrameCap();
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
