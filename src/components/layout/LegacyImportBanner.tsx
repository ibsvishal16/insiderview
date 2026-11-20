import React, { useState } from 'react';
import { DownloadCloud, X } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';

export const LegacyImportBanner: React.FC = () => {
  const legacyImportAvailable = useAppStore((s) => s.legacyImportAvailable);
  const setLegacyImportAvailable = useAppStore((s) => s.setLegacyImportAvailable);
  const applyWorkspaceFromServer = useAppStore((s) => s.applyWorkspaceFromServer);
  const [busy, setBusy] = useState(false);

  if (!legacyImportAvailable) {
    return null;
  }

  const handleImport = async (importValues: boolean) => {
    setBusy(true);
    try {
      const res = await backendClient.importLegacyWorkspace(importValues);
      if (importValues && res.workspace) {
        applyWorkspaceFromServer(res.workspace);
      }
      setLegacyImportAvailable(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="legacy-import-banner" data-testid="legacy-import-banner" role="region">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <DownloadCloud size={15} color="#5B8DEF" />
        <span>
          Previous anonymous workspace settings were found on this device. Would you like to import
          them into your personal workspace?
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          className="legacy-btn primary"
          data-testid="import-legacy-btn"
          disabled={busy}
          onClick={() => void handleImport(true)}
        >
          Import Previous Settings
        </button>
        <button
          type="button"
          className="legacy-btn"
          data-testid="dismiss-legacy-btn"
          disabled={busy}
          onClick={() => void handleImport(false)}
          title="Start fresh with clean default workspace"
        >
          <X size={12} />
          Start Fresh
        </button>
      </div>
    </div>
  );
};
