import type { SystemHealthTelemetry } from '../types/market';

const SECRET_KEY_RE = /(token|secret|apikey|api_key|password|passwd|authorization|cookie|chatid|chat_id|credential)/i;

/**
 * Recursively redacts any sensitive credential keys before exporting diagnostics.
 */
export function scrubSensitiveDiagnosticData<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => scrubSensitiveDiagnosticData(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubSensitiveDiagnosticData(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

export interface DiagnosticExportInput {
  connectionState: string;
  streamState: string;
  streamChannel: string | null;
  selectedSymbol: string;
  selectedInstrumentId: string;
  activeTimeframe: string;
  activeChartType: string;
  candleCount: number;
  indicatorCount: number;
  activeAlertCount: number;
  compareEnabled: boolean;
  mansfieldRsEnabled: boolean;
  liveFps: number | null;
  liveFrameMs: number | null;
  gpuTelemetry: unknown;
  workerTelemetry: unknown;
  wsTransportStatus: unknown;
  healthTelemetry: SystemHealthTelemetry | null;
}

export interface InsiderviewDiagnosticReport {
  schemaVersion: '1.0';
  exportedAtIso: string;
  runtime: {
    platform: string;
    userAgent: string;
    hardwareCores: number | null;
    deviceMemoryGb: number | null;
  };
  performance: {
    liveFps: number | null;
    liveFrameMs: number | null;
    gpu: unknown;
    worker: unknown;
  };
  workspace: {
    selectedSymbol: string;
    selectedInstrumentId: string;
    activeTimeframe: string;
    activeChartType: string;
    candleCount: number;
    indicatorCount: number;
    activeAlertCount: number;
    compareEnabled: boolean;
    mansfieldRsEnabled: boolean;
  };
  connectivity: {
    connectionState: string;
    streamState: string;
    streamChannel: string | null;
    wsTransportStatus: unknown;
  };
  systemHealth: SystemHealthTelemetry | null;
}

export function buildSanitizedDiagnosticReport(
  input: DiagnosticExportInput,
): InsiderviewDiagnosticReport {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const rawReport: InsiderviewDiagnosticReport = {
    schemaVersion: '1.0',
    exportedAtIso: new Date().toISOString(),
    runtime: {
      platform: nav?.platform || 'unknown',
      userAgent: nav?.userAgent || 'unknown',
      hardwareCores:
        typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
      deviceMemoryGb:
        nav && 'deviceMemory' in nav && typeof (nav as { deviceMemory?: number }).deviceMemory === 'number'
          ? (nav as { deviceMemory?: number }).deviceMemory ?? null
          : null,
    },
    performance: {
      liveFps: input.liveFps,
      liveFrameMs: input.liveFrameMs,
      gpu: input.gpuTelemetry,
      worker: input.workerTelemetry,
    },
    workspace: {
      selectedSymbol: input.selectedSymbol,
      selectedInstrumentId: input.selectedInstrumentId,
      activeTimeframe: input.activeTimeframe,
      activeChartType: input.activeChartType,
      candleCount: input.candleCount,
      indicatorCount: input.indicatorCount,
      activeAlertCount: input.activeAlertCount,
      compareEnabled: input.compareEnabled,
      mansfieldRsEnabled: input.mansfieldRsEnabled,
    },
    connectivity: {
      connectionState: input.connectionState,
      streamState: input.streamState,
      streamChannel: input.streamChannel,
      wsTransportStatus: input.wsTransportStatus,
    },
    systemHealth: input.healthTelemetry,
  };

  return scrubSensitiveDiagnosticData(rawReport);
}

export function downloadDiagnosticReportJson(
  report: InsiderviewDiagnosticReport,
): { filename: string; jsonBytes: number } {
  const stamp = report.exportedAtIso.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `insiderview-diagnostics-${stamp}.json`;
  const json = JSON.stringify(report, null, 2);

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore cleanup error
      }
    }, 1000);
  }

  return { filename, jsonBytes: json.length };
}
