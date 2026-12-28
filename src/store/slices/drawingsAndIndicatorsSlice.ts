import {
  isSameInstrumentId,
  matchesInstrumentDrawing,
  sharedCloudSyncClient,
} from '../../services/cloudSyncClient';
import type { OrderflowMarkersSettings, CompareOverlayConfig } from '../../types/market';
import type { ChartDrawingObject } from '../../chart-engine/drawing-tools';
import { formatIndicatorDisplayName, getIndicatorMeta } from '../../chart-engine/indicators';
import type { AppState, StoreSet } from '../types';
import {
  inferIndicatorTypeId,
  ALLOWED_DRAWING_TOOLS,
  sanitizeDrawingStyleSettings,
  reconcileUndoRedoDrawingsForSync,
} from '../sanitizers';

export type DrawingsAndIndicatorsSlice = Pick<
  AppState,
  | 'pushDrawingsHistory'
  | 'undoDrawings'
  | 'redoDrawings'
  | 'addDrawing'
  | 'setSelectedDrawingId'
  | 'setEditingDrawingId'
  | 'updateDrawing'
  | 'updateDrawingObject'
  | 'setDrawingToolDefault'
  | 'resetDrawingToolDefault'
  | 'saveDrawingTemplate'
  | 'renameDrawingTemplate'
  | 'deleteDrawingTemplate'
  | 'removeDrawing'
  | 'clearDrawings'
  | 'toggleIndicator'
  | 'setSelectedIndicatorId'
  | 'setSelectedVolumeProfileId'
  | 'removeSelectedVolumeProfile'
  | 'addIndicator'
  | 'removeIndicator'
  | 'clearAllIndicators'
  | 'updateIndicatorParams'
  | 'openIndicatorSettingsModal'
  | 'closeIndicatorSettingsModal'
  | 'updateIndicator'
>;

const matchesLegacyTwoPartId = (a: string, b: string): boolean => {
  const pa = a.split(':');
  const pb = b.split(':');
  if (pa.length === 2 && pb.length === 3) return pa[0] === pb[0] && pa[1] === pb[2];
  if (pa.length === 3 && pb.length === 2) return pa[0] === pb[0] && pa[2] === pb[1];
  return false;
};

const matchesDrawingScope = (d: ChartDrawingObject, scopeKey: string): boolean => {
  const dInst = d.instrumentId?.trim().toUpperCase();
  if (!dInst) return false;
  if (dInst === scopeKey) return true;
  if (
    isSameInstrumentId(dInst, scopeKey) ||
    matchesLegacyTwoPartId(dInst, scopeKey) ||
    matchesInstrumentDrawing(dInst, scopeKey)
  ) {
    return true;
  }
  return dInst.replace(/^SYM:/i, '') === scopeKey.replace(/^SYM:/i, '');
};

const resolveHistoryScopeKey = (
  map: Record<string, ChartDrawingObject[][]>,
  scopeKey: string,
): string => {
  if (map[scopeKey] && map[scopeKey].length > 0) return scopeKey;
  for (const k of Object.keys(map)) {
    if (
      map[k] &&
      map[k].length > 0 &&
      (isSameInstrumentId(k, scopeKey) || matchesLegacyTwoPartId(k, scopeKey))
    ) {
      return k;
    }
  }
  return scopeKey;
};

export const createDrawingsAndIndicatorsSlice = (set: StoreSet): DrawingsAndIndicatorsSlice => ({
  pushDrawingsHistory: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (!scopeKey) {
        return {
          drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
          drawingsFuture: [],
        };
      }
      const scoped = prev.drawings.filter((d) => matchesDrawingScope(d, scopeKey));
      const prevHist = prev.drawingsHistoryBySymbol[scopeKey] ?? [];
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawingsHistoryBySymbol: {
          ...prev.drawingsHistoryBySymbol,
          [scopeKey]: [...prevHist, scoped].slice(-50),
        },
        drawingsFutureBySymbol: {
          ...prev.drawingsFutureBySymbol,
          [scopeKey]: [],
        },
      };
    }),
  undoDrawings: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (scopeKey) {
        const resolvedKey = resolveHistoryScopeKey(prev.drawingsHistoryBySymbol, scopeKey);
        const scopedHist = prev.drawingsHistoryBySymbol[resolvedKey] ?? [];
        if (scopedHist.length > 0) {
          const nextScopedHist = [...scopedHist];
          const prevScopedDrawings = nextScopedHist.pop()!;
          const curScopedDrawings = prev.drawings.filter((d) => matchesDrawingScope(d, resolvedKey));
          const otherDrawings = prev.drawings.filter((d) => !matchesDrawingScope(d, resolvedKey));
          const merged = reconcileUndoRedoDrawingsForSync(prev.drawings, [
            ...otherDrawings,
            ...prevScopedDrawings,
          ]);
          const prevScopedFuture = prev.drawingsFutureBySymbol[resolvedKey] ?? [];
          const nextScopedFuture = [curScopedDrawings, ...prevScopedFuture].slice(0, 50);
          const selectedStillExists = merged.some((d) => d.id === prev.selectedDrawingId);
          return {
            drawings: merged,
            drawingsHistoryBySymbol: {
              ...prev.drawingsHistoryBySymbol,
              [resolvedKey]: nextScopedHist,
            },
            drawingsFutureBySymbol: {
              ...prev.drawingsFutureBySymbol,
              [resolvedKey]: nextScopedFuture,
            },
            selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
            editingDrawingId: null,
          };
        }
        return prev;
      }
      if (prev.drawingsHistory.length === 0) return prev;
      const history = [...prev.drawingsHistory];
      const previousDrawings = reconcileUndoRedoDrawingsForSync(prev.drawings, history.pop()!);
      const future = [prev.drawings, ...prev.drawingsFuture].slice(0, 50);
      const selectedStillExists = previousDrawings.some((d) => d.id === prev.selectedDrawingId);
      return {
        drawings: previousDrawings,
        drawingsHistory: history,
        drawingsFuture: future,
        selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
        editingDrawingId: null,
      };
    }),
  redoDrawings: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (scopeKey) {
        const resolvedKey = resolveHistoryScopeKey(prev.drawingsFutureBySymbol, scopeKey);
        const scopedFuture = prev.drawingsFutureBySymbol[resolvedKey] ?? [];
        if (scopedFuture.length > 0) {
          const nextScopedFuture = [...scopedFuture];
          const restoredScoped = nextScopedFuture.shift()!;
          const curScopedDrawings = prev.drawings.filter((d) => matchesDrawingScope(d, resolvedKey));
          const otherDrawings = prev.drawings.filter((d) => !matchesDrawingScope(d, resolvedKey));
          const merged = reconcileUndoRedoDrawingsForSync(prev.drawings, [
            ...otherDrawings,
            ...restoredScoped,
          ]);
          const prevScopedHist = prev.drawingsHistoryBySymbol[resolvedKey] ?? [];
          const nextScopedHist = [...prevScopedHist, curScopedDrawings].slice(-50);
          const selectedStillExists = merged.some((d) => d.id === prev.selectedDrawingId);
          return {
            drawings: merged,
            drawingsHistoryBySymbol: {
              ...prev.drawingsHistoryBySymbol,
              [resolvedKey]: nextScopedHist,
            },
            drawingsFutureBySymbol: {
              ...prev.drawingsFutureBySymbol,
              [resolvedKey]: nextScopedFuture,
            },
            selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
            editingDrawingId: null,
          };
        }
        return prev;
      }
      if (prev.drawingsFuture.length === 0) return prev;
      const future = [...prev.drawingsFuture];
      const nextDrawings = reconcileUndoRedoDrawingsForSync(prev.drawings, future.shift()!);
      const history = [...prev.drawingsHistory, prev.drawings].slice(-50);
      const selectedStillExists = nextDrawings.some((d) => d.id === prev.selectedDrawingId);
      return {
        drawings: nextDrawings,
        drawingsHistory: history,
        drawingsFuture: future,
        selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
        editingDrawingId: null,
      };
    }),
  addDrawing: (drawing) =>
    set((prev) => {
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawing.id);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawing.id);
      }
      const nowMs = Math.max(Date.now(), prevTombTs + 1);
      const stampedDrawing: ChartDrawingObject = {
        ...drawing,
        createdAtMs:
          typeof drawing.createdAtMs === 'number' && Number.isFinite(drawing.createdAtMs)
            ? drawing.createdAtMs
            : nowMs,
        updatedAtMs: Math.max(
          typeof drawing.updatedAtMs === 'number' && Number.isFinite(drawing.updatedAtMs)
            ? drawing.updatedAtMs
            : nowMs,
          prevTombTs + 1,
        ),
      };
      const scopeKey = stampedDrawing.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: [...prev.drawings, stampedDrawing],
        selectedDrawingId: stampedDrawing.id,
      };
    }),
  setSelectedDrawingId: (selectedDrawingId) => set({ selectedDrawingId }),
  setEditingDrawingId: (editingDrawingId) => set({ editingDrawingId }),
  updateDrawing: (drawingId, points) =>
    set((prev) => {
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawingId);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawingId);
      }
      const nextTs = Math.max(Date.now(), prevTombTs + 1);
      return {
        drawings: prev.drawings.map((d) =>
          d.id === drawingId
            ? { ...d, points, updatedAtMs: Math.max(nextTs, (d.updatedAtMs ?? d.createdAtMs ?? 0) + 1) }
            : d,
        ),
      };
    }),
  updateDrawingObject: (drawingId, partial) =>
    set((prev) => {
      const target = prev.drawings.find((d) => d.id === drawingId);
      if (!target) return prev;
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawingId);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawingId);
      }
      const nextTs = Math.max(Date.now(), prevTombTs + 1, (target.updatedAtMs ?? target.createdAtMs ?? 0) + 1);
      const scopeKey = target.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: prev.drawings.map((d) => {
          if (d.id !== drawingId) return d;
          const nextTool =
            partial.tool && ALLOWED_DRAWING_TOOLS.has(partial.tool) ? partial.tool : d.tool;
          return {
            ...d,
            ...sanitizeDrawingStyleSettings({ ...d, ...partial }, nextTool),
            tool: nextTool,
            ...(Array.isArray(partial.points) ? { points: partial.points } : {}),
            updatedAtMs: nextTs,
          };
        }),
      };
    }),
  setDrawingToolDefault: (tool, settings) =>
    set((prev) => ({
      drawingToolDefaults: {
        ...prev.drawingToolDefaults,
        [tool]: sanitizeDrawingStyleSettings({ ...prev.drawingToolDefaults[tool], ...settings }, tool),
      },
    })),
  resetDrawingToolDefault: (tool) =>
    set((prev) => {
      const next = { ...prev.drawingToolDefaults };
      delete next[tool];
      return { drawingToolDefaults: next };
    }),
  saveDrawingTemplate: (tool, name, settings) =>
    set((prev) => {
      const cleanName = name.trim().slice(0, 48);
      if (!cleanName) return prev;
      const sanitized = sanitizeDrawingStyleSettings(settings, tool);
      const existing = prev.drawingTemplates.find(
        (t) => t.tool === tool && t.name.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing) {
        return {
          drawingTemplates: prev.drawingTemplates.map((t) =>
            t.id === existing.id
              ? { ...t, name: cleanName, settings: sanitized, updatedAtMs: Date.now() }
              : t,
          ),
        };
      }
      return {
        drawingTemplates: [
          ...prev.drawingTemplates,
          {
            id: `dtpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            tool,
            name: cleanName,
            settings: sanitized,
            updatedAtMs: Date.now(),
          },
        ].slice(0, 60),
      };
    }),
  renameDrawingTemplate: (templateId, name) =>
    set((prev) => {
      const cleanName = name.trim().slice(0, 48);
      if (!cleanName) return prev;
      return {
        drawingTemplates: prev.drawingTemplates.map((t) =>
          t.id === templateId ? { ...t, name: cleanName, updatedAtMs: Date.now() } : t,
        ),
      };
    }),
  deleteDrawingTemplate: (templateId) =>
    set((prev) => ({
      drawingTemplates: prev.drawingTemplates.filter((t) => t.id !== templateId),
    })),
  removeDrawing: (drawingId) =>
    set((prev) => {
      const target = prev.drawings.find((d) => d.id === drawingId);
      if (target && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('drawing', drawingId, Date.now());
      }
      const scopeKey = target?.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: prev.drawings.filter((d) => d.id !== drawingId),
        selectedDrawingId: prev.selectedDrawingId === drawingId ? null : prev.selectedDrawingId,
        editingDrawingId: prev.editingDrawingId === drawingId ? null : prev.editingDrawingId,
      };
    }),
  clearDrawings: (targetIdOrSymbol, secondaryKey) =>
    set((prev) => {
      const t1 = targetIdOrSymbol?.trim().toUpperCase();
      const t2 = secondaryKey?.trim().toUpperCase();
      const matchesLegacyTwoPart = (a: string, b: string): boolean => {
        const pa = a.split(':');
        const pb = b.split(':');
        if (pa.length === 2 && pb.length === 3) return pa[0] === pb[0] && pa[1] === pb[2];
        if (pa.length === 3 && pb.length === 2) return pa[0] === pb[0] && pa[2] === pb[1];
        return false;
      };
      const nextDrawings = t1 || t2
        ? prev.drawings.filter((d) => {
            const dInst = d.instrumentId?.trim().toUpperCase();
            const dSym = (d as any).symbol?.trim().toUpperCase();
            if (t1 && (dInst === t1 || dSym === t1)) return false;
            if (t2 && (dInst === t2 || dSym === t2)) return false;
            if (t1 && dInst && (isSameInstrumentId(dInst, t1) || matchesLegacyTwoPart(dInst, t1))) return false;
            if (t2 && dInst && (isSameInstrumentId(dInst, t2) || matchesLegacyTwoPart(dInst, t2))) return false;
            if (t1 && dInst?.replace(/^SYM:/i, '') === t1.replace(/^SYM:/i, '')) return false;
            if (t2 && dInst?.replace(/^SYM:/i, '') === t2.replace(/^SYM:/i, '')) return false;
            if (t1 && dInst?.replace(/^OPTION:/i, '') === t1.replace(/^OPTION:/i, '')) return false;
            if (t2 && dInst?.replace(/^OPTION:/i, '') === t2.replace(/^OPTION:/i, '')) return false;
            return true;
          })
        : [];
      if (nextDrawings.length === prev.drawings.length) return prev;
      const nextSet = new Set(nextDrawings.map((d) => d.id));
      const removedDrawingIds = prev.drawings
        .filter((d) => !nextSet.has(d.id))
        .map((d) => d.id);
      if (removedDrawingIds.length > 0 && sharedCloudSyncClient.hasActiveSession()) {
        const nowMs = Date.now();
        sharedCloudSyncClient.recordLocalDeletions(
          removedDrawingIds.map((entityKey) => ({
            entityType: 'drawing' as const,
            entityKey,
            deletedAtMs: nowMs,
          })),
        );
      }
      const nextHistBySym = { ...prev.drawingsHistoryBySymbol };
      const nextFutBySym = { ...prev.drawingsFutureBySymbol };
      const affectedKeys = new Set<string>();
      if (t1) affectedKeys.add(t1);
      for (const d of prev.drawings) {
        if (!nextSet.has(d.id) && d.instrumentId) {
          affectedKeys.add(d.instrumentId.trim().toUpperCase());
        }
      }
      for (const k of affectedKeys) {
        const scopedPrev = prev.drawings.filter((d) => matchesDrawingScope(d, k));
        if (scopedPrev.length > 0) {
          nextHistBySym[k] = [...(nextHistBySym[k] ?? []), scopedPrev].slice(-50);
          nextFutBySym[k] = [];
        }
      }
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawingsHistoryBySymbol: nextHistBySym,
        drawingsFutureBySymbol: nextFutBySym,
        drawings: nextDrawings,
        selectedDrawingId: null,
        editingDrawingId: null,
      };
    }),
  toggleIndicator: (indicatorId) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) =>
        ind.id === indicatorId ? { ...ind, enabled: !ind.enabled, updatedAtMs: Date.now() } : ind,
      ),
    })),
  setSelectedIndicatorId: (selectedIndicatorId) => set({ selectedIndicatorId }),
  setSelectedVolumeProfileId: (selectedVolumeProfileId) => set({ selectedVolumeProfileId }),
  removeSelectedVolumeProfile: (id) =>
    set((prev) => {
      if (id === 'vrvp') {
        return {
          volumeProfileSettings: { ...prev.volumeProfileSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'svp') {
        return {
          svpSettings: { ...prev.svpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'pvp') {
        return {
          pvpSettings: { ...prev.pvpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'avp') {
        return {
          avpSettings: { ...prev.avpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      return { selectedVolumeProfileId: null };
    }),
  addIndicator: (typeId) =>
    set((prev) => {
      if (prev.indicators.length >= 20) {
        return prev;
      }
      const meta = getIndicatorMeta(typeId);
      let seq = 0;
      let id = `${typeId}-${Date.now().toString(36)}`;
      while (prev.indicators.some((ind) => ind.id === id)) {
        seq += 1;
        id = `${typeId}-${Date.now().toString(36)}-${seq}`;
      }
      return {
        selectedIndicatorId: id,
        indicators: [
          ...prev.indicators,
          {
            id,
            typeId,
            name: formatIndicatorDisplayName(typeId, meta.defaultParams, meta.shortLabel),
            enabled: true,
            params: { ...meta.defaultParams },
            color: meta.defaultColor,
            ...(typeId === 'psar' ? { lineStyle: 'dotted' as const } : {}),
            ...(typeId === 'cci' ? { source: 'hlc3' as const } : {}),
          },
        ],
      };
    }),
  removeIndicator: (indicatorId) =>
    set((prev) => {
      const existed = prev.indicators.some((ind) => ind.id === indicatorId);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('indicator', indicatorId, Date.now());
      }
      return {
        indicators: prev.indicators.filter((ind) => ind.id !== indicatorId),
        selectedIndicatorId:
          prev.selectedIndicatorId === indicatorId ? null : prev.selectedIndicatorId,
      };
    }),
  clearAllIndicators: () =>
    set((prev) => {
      const nextOrderflowMarkers: OrderflowMarkersSettings = {
        ...prev.orderflowMarkersSettings,
        dynamicLevelsEnabled: false,
        absorptionMarkersEnabled: false,
        icebergMarkersEnabled: false,
        sweepMarkersEnabled: false,
        divergenceMarkersEnabled: false,
        speedBurstEnabled: false,
        hvnProfileEnabled: false,
        hvnProfileHidden: false,
        imbalanceLevelsEnabled: false,
        imbalanceLevelsHidden: false,
        heavyAbsorptionEnabled: false,
        heavyAbsorptionHidden: false,
      };
      const nextCompare: CompareOverlayConfig = {
        ...prev.compareOverlayConfig,
        enabled: false,
      };
      // Also remove indicator-anchored tools added from IndicatorsModal (AVWAP / FRVP / AVP / FRDP / ADP / FRVDT)
      // on the active chart while preserving regular user drawings (trendlines, rectangles, etc.).
      const INDICATOR_ANCHORED_TOOLS = new Set(['avwap', 'frvp', 'avp', 'frdp', 'adp', 'frvdt']);
      const activeId = prev.selectedInstrumentId?.trim().toUpperCase() || '';
      const activeSym = prev.selectedSymbol?.trim().toUpperCase() || '';
      const matchesLegacyTwoPart = (a: string, b: string): boolean => {
        const pa = a.split(':');
        const pb = b.split(':');
        if (pa.length === 2 && pb.length === 3) return pa[0] === pb[0] && pa[1] === pb[2];
        if (pa.length === 3 && pb.length === 2) return pa[0] === pb[0] && pa[2] === pb[1];
        return false;
      };
      const nextDrawings = prev.drawings.filter((d) => {
        if (!INDICATOR_ANCHORED_TOOLS.has(d.tool)) return true;
        if (!activeId && !activeSym) return false;
        const dInst = d.instrumentId?.trim().toUpperCase() || '';
        const dSym = ((d as any).symbol as string | undefined)?.trim().toUpperCase() || '';
        const matchesActive =
          (activeId && (dInst === activeId || dSym === activeId || (dInst && (isSameInstrumentId(dInst, activeId) || matchesLegacyTwoPart(dInst, activeId))))) ||
          (activeSym && (dInst === activeSym || dSym === activeSym || (dInst && (isSameInstrumentId(dInst, activeSym) || matchesLegacyTwoPart(dInst, activeSym))))) ||
          (activeSym && dInst.replace(/^SYM:/i, '') === activeSym.replace(/^SYM:/i, ''));
        return !matchesActive;
      });
      const drawingsChanged = nextDrawings.length !== prev.drawings.length;
      if (sharedCloudSyncClient.hasActiveSession()) {
        const nowMs = Date.now();
        const delEntries: Array<{ entityType: 'indicator' | 'drawing'; entityKey: string; deletedAtMs: number }> = [];
        for (const ind of prev.indicators) {
          if (ind?.id) delEntries.push({ entityType: 'indicator', entityKey: ind.id, deletedAtMs: nowMs });
        }
        if (drawingsChanged) {
          const keptIds = new Set(nextDrawings.map((d) => d.id));
          for (const d of prev.drawings) {
            if (d?.id && !keptIds.has(d.id)) {
              delEntries.push({ entityType: 'drawing', entityKey: d.id, deletedAtMs: nowMs });
            }
          }
        }
        if (delEntries.length > 0) {
          sharedCloudSyncClient.recordLocalDeletions(delEntries);
        }
      }
      const selectedDrawingRemoved =
        drawingsChanged &&
        prev.selectedDrawingId !== null &&
        !nextDrawings.some((d) => d.id === prev.selectedDrawingId);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(
            'insiderview_orderflow_markers_v1',
            JSON.stringify(nextOrderflowMarkers),
          );
          window.localStorage.setItem('insiderview_compare_overlay_v1', JSON.stringify(nextCompare));
        }
      } catch {
        // Ignore storage quota errors
      }
      return {
        indicators: [],
        selectedIndicatorId: null,
        selectedVolumeProfileId: null,
        isIndicatorSettingsModalOpen: false,
        editingIndicatorId: null,
        activePythonOverlays: [],
        activePythonMarkers: [],
        orderflowMarkersSettings: nextOrderflowMarkers,
        compareOverlayConfig: nextCompare,
        depthHeatmapEnabled: false,
        volumeProfileSettings: { ...prev.volumeProfileSettings, enabled: false },
        svpSettings: { ...prev.svpSettings, enabled: false },
        pvpSettings: { ...prev.pvpSettings, enabled: false },
        volumeBubbleSettings: { ...prev.volumeBubbleSettings, enabled: false },
        vdpSettings: { ...prev.vdpSettings, enabled: false },
        isMarketProfileActive: false,
        marketProfileSettings: { ...prev.marketProfileSettings, enabled: false },
        vdtProfileSettings: { ...prev.vdtProfileSettings, enabled: false },
        isVdtProfileSettingsOpen: false,
        liquidityRadarSettings: { ...prev.liquidityRadarSettings, enabled: false },
        isLiquidityRadarSettingsOpen: false,
        fiftyTwoWeekSettings: { ...prev.fiftyTwoWeekSettings, enabled: false },
        isFiftyTwoWeekSettingsOpen: false,
        cprPivotsSettings: { ...prev.cprPivotsSettings, enabled: false },
        prevHighLowSettings: { ...prev.prevHighLowSettings, enabled: false },
        orbSettings: { ...prev.orbSettings, enabled: false },
        tier1LevelsSettingsTarget: null,
        bosChochSettings: { ...prev.bosChochSettings, enabled: false },
        fvgSettings: { ...prev.fvgSettings, enabled: false },
        obEqhlSettings: { ...prev.obEqhlSettings, enabled: false },
        autoSrSettings: { ...prev.autoSrSettings, enabled: false },
        tier2SmcSettingsTarget: null,
        autoFibSettings: { ...prev.autoFibSettings, enabled: false },
        candlePatternsSettings: { ...prev.candlePatternsSettings, enabled: false },
        linRegChannelSettings: { ...prev.linRegChannelSettings, enabled: false },
        zigZagSettings: { ...prev.zigZagSettings, enabled: false },
        tier4OverlaySettingsTarget: null,
        chartSettings: {
          ...prev.chartSettings,
          showOiLevels: false,
          showGexLevels: false,
          showVolume: false,
          orderflowBarFootprintOverlay: false,
        },
        ...(drawingsChanged
          ? {
              drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
              drawingsFuture: [],
              ...(activeId
                ? {
                    drawingsHistoryBySymbol: {
                      ...prev.drawingsHistoryBySymbol,
                      [activeId]: [
                        ...(prev.drawingsHistoryBySymbol[activeId] ?? []),
                        prev.drawings.filter((d) => matchesDrawingScope(d, activeId)),
                      ].slice(-50),
                    },
                    drawingsFutureBySymbol: {
                      ...prev.drawingsFutureBySymbol,
                      [activeId]: [],
                    },
                  }
                : {}),
              drawings: nextDrawings,
              ...(selectedDrawingRemoved ? { selectedDrawingId: null, editingDrawingId: null } : {}),
            }
          : {}),
      };
    }),
  updateIndicatorParams: (indicatorId, params) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) => {
        if (ind.id !== indicatorId) return ind;
        const nextParams = { ...ind.params, ...params };
        const typeId = ind.typeId ?? inferIndicatorTypeId(ind.id, ind.typeId);
        const meta = getIndicatorMeta(typeId);
        return {
          ...ind,
          params: nextParams,
          name: formatIndicatorDisplayName(typeId, nextParams, meta.shortLabel),
        };
      }),
    })),
  openIndicatorSettingsModal: (indicatorId) =>
    set({
      isIndicatorSettingsModalOpen: true,
      editingIndicatorId: indicatorId,
      selectedIndicatorId: indicatorId,
    }),
  closeIndicatorSettingsModal: () =>
    set({
      isIndicatorSettingsModalOpen: false,
      editingIndicatorId: null,
    }),
  updateIndicator: (indicatorId, updates) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) => {
        if (ind.id !== indicatorId) return ind;
        const merged = { ...ind, ...updates, updatedAtMs: Date.now() };
        if (updates.params && (!updates.name || updates.name === ind.name)) {
          const typeId = merged.typeId ?? inferIndicatorTypeId(merged.id, merged.typeId);
          const meta = getIndicatorMeta(typeId);
          merged.name = formatIndicatorDisplayName(typeId, merged.params, meta.shortLabel);
        }
        return merged;
      }),
    })),
});
