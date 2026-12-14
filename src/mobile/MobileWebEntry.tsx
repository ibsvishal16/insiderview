import React, { Suspense, lazy, useEffect, useState } from 'react';
import { sharedCloudSyncClient, type CloudSyncState } from '../services/cloudSyncClient';
import { MobileAuthGate, isMobileJwtExpired } from './MobileAuthGate';

const LazyMobileApp = lazy(() =>
  import('./MobileApp').then((m) => ({ default: m.MobileApp })),
);

const mobileChartFallback = (
  <div
    style={{
      width: '100vw',
      height: '100dvh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: '#0B0F19',
      color: '#93C5FD',
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSize: 13,
      fontWeight: 600,
    }}
  >
    Loading Insiderview Mobile...
  </div>
);

/**
 * Lightweight auth-first entry for Mobile Web (<768px):
 * Renders `MobileAuthGate` immediately without downloading `chart-engine` (360 KB),
 * `tv-engine` (75 KB), or `MobileApp` (202 KB) until the user has a valid session.
 */
export const MobileWebEntry: React.FC = () => {
  const [cloudState, setCloudState] = useState<CloudSyncState>(() =>
    sharedCloudSyncClient.getState(),
  );

  useEffect(() => {
    return sharedCloudSyncClient.subscribe((next) => {
      setCloudState(next);
    });
  }, []);

  const isAuthenticated = Boolean(
    cloudState.token && cloudState.user && !isMobileJwtExpired(cloudState.token),
  );

  if (!isAuthenticated) {
    return (
      <MobileAuthGate
        onAuthenticated={() => {
          setCloudState(sharedCloudSyncClient.getState());
        }}
      />
    );
  }

  return (
    <Suspense fallback={mobileChartFallback}>
      <LazyMobileApp />
    </Suspense>
  );
};

export default MobileWebEntry;
