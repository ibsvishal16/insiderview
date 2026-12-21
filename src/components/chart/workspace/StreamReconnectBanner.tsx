import React from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { formatFriendlyFeedMessage } from './chartWorkspaceHelpers';

export const StreamReconnectBanner: React.FC = React.memo(() => {
  const streamState = useAppStore((s) => s.streamState);
  const streamError = useAppStore((s) => s.streamError);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const appTheme = useAppStore((s) => s.appTheme);

  if (streamState !== 'RECONNECTING' && streamState !== 'ERROR') {
    return null;
  }

  const friendlyErr = formatFriendlyFeedMessage(streamError);
  const isReconnecting = streamState === 'RECONNECTING';
  const isLight = appTheme === 'light';

  return (
    <div
      data-testid="chart-stream-reconnect-banner"
      role="status"
      style={{
        background: isReconnecting
          ? isLight
            ? '#FEF3C7'
            : 'rgba(245, 158, 11, 0.14)'
          : isLight
            ? '#FEE2E2'
            : 'rgba(242, 54, 69, 0.14)',
        borderBottom: `1px solid ${
          isReconnecting
            ? isLight
              ? '#F59E0B'
              : 'rgba(251, 191, 36, 0.36)'
            : isLight
              ? '#EF4444'
              : 'rgba(242, 54, 69, 0.38)'
        }`,
        color: isReconnecting
          ? isLight
            ? '#92400E'
            : '#FCD34D'
          : isLight
            ? '#991B1B'
            : '#FCA5A5',
        backdropFilter: 'blur(8px)',
        fontSize: 11.5,
        fontWeight: isLight ? 600 : 500,
        fontFamily: 'var(--font-ui)',
        padding: '5px 14px',
        zIndex: 15,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: 99,
          background: isReconnecting
            ? isLight
              ? '#D97706'
              : '#FBBF24'
            : isLight
              ? '#DC2626'
              : '#F87171',
          boxShadow: isReconnecting
            ? isLight
              ? '0 0 0 2px rgba(217, 119, 6, 0.18)'
              : '0 0 6px rgba(251, 191, 36, 0.65)'
            : isLight
              ? '0 0 0 2px rgba(220, 38, 38, 0.18)'
              : '0 0 6px rgba(248, 113, 113, 0.65)',
          flexShrink: 0,
        }}
      />
      <span>
        {isReconnecting ? 'Reconnecting Live Feed' : 'Feed Notice'} ({selectedSymbol} · {activeTimeframe})
        {friendlyErr ? ` — ${friendlyErr}` : ''}
      </span>
    </div>
  );
});
