import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LOG_RECORD_BYTES = 64 * 1024;
const LOG_BACKUP_COUNT = 3;
type LogFileOperations = Pick<typeof fs, 'existsSync' | 'statSync' | 'unlinkSync' | 'renameSync'>;

const sensitiveFieldNames = new Set([
  'access_token', 'api_key', 'api_secret', 'app_secret', 'auth_code', 'authorization',
  'client_secret', 'cloud_refresh_token', 'cloud_token', 'github_token', 'password',
  'pin', 'refresh_token', 'secret', 'secret_key', 'session_token', 'token', 'totp_key',
]);
const normalizedSensitiveFieldNames = new Set(
  [...sensitiveFieldNames].map((name) => name.replace(/[^a-z0-9]/g, '')),
);
const inlineSecretPattern = /["']?(api[_-]?key|api[_-]?secret|app[_-]?secret|auth[_-]?code|client[_-]?secret|cloud[_-]?refresh[_-]?token|cloud[_-]?token|github[_-]?token|secret[_-]?key|secret|access[_-]?token|refresh[_-]?token|session[_-]?token|totp[_-]?key|password|pin|authorization|token)["']?\s*[:=]\s*(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi;
const authHeaderPattern = /\bauthorization\b\s*[:=]\s*(?:bearer|basic)\s+[^\s,;&}]+/gi;
const bearerPattern = /\bbearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const querySecretPattern = /([?&](?:access[_-]?token|api[_-]?key|api[_-]?secret|app[_-]?secret|auth[_-]?code|key|password|pin|refresh[_-]?token|session[_-]?token|token)=)[^&#\s]+/gi;

export function sanitizeLogText(value: string): string {
  return value
    .replace(authHeaderPattern, 'authorization=[REDACTED]')
    .replace(bearerPattern, 'Bearer [REDACTED]')
    .replace(inlineSecretPattern, (_match, field: string) => `${field}=[REDACTED]`)
    .replace(querySecretPattern, '$1[REDACTED]');
}

export function sanitizeLogValue(
  value: unknown,
  fieldName = '',
  seen = new WeakSet<object>(),
): unknown {
  const normalizedFieldName = fieldName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (sensitiveFieldNames.has(fieldName.toLowerCase()) || normalizedSensitiveFieldNames.has(normalizedFieldName)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') return sanitizeLogText(value);
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => sanitizeLogValue(item, '', seen));
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (value instanceof Error) {
      return {
        name: value.name,
        message: sanitizeLogText(value.message),
      };
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        sanitizeLogValue(item, key, seen),
      ]),
    );
  }
  return value;
}

export function getAppDataRoot(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'InsiderviewDesktop');
}

let cachedLogsDir: string | null = null;

export function getLogsDirectory(): string {
  const logsDir = path.join(getAppDataRoot(), 'logs');
  if (cachedLogsDir !== logsDir) {
    fs.mkdirSync(logsDir, { recursive: true });
    cachedLogsDir = logsDir;
  }
  return logsDir;
}

export function rotateLogIfNeeded(
  logFile: string,
  incomingBytes: number,
  fileOperations: LogFileOperations = fs,
  maxBytes = MAX_LOG_FILE_BYTES,
  backupCount = LOG_BACKUP_COUNT,
): void {
  const currentBytes = fileOperations.existsSync(logFile) ? fileOperations.statSync(logFile).size : 0;
  if (currentBytes + incomingBytes <= maxBytes) return;

  for (let index = backupCount; index >= 1; index -= 1) {
    const source = index === 1 ? logFile : `${logFile}.${index - 1}`;
    const destination = `${logFile}.${index}`;
    if (!fileOperations.existsSync(source)) continue;
    if (fileOperations.existsSync(destination)) fileOperations.unlinkSync(destination);
    fileOperations.renameSync(source, destination);
  }
}

export function logDesktopEvent(
  event: string,
  message: string,
  level: LogLevel = 'INFO',
  details: Record<string, unknown> = {},
): void {
  try {
    const logsDir = getLogsDirectory();
    const logFile = path.join(logsDir, 'electron.jsonl');
    const record = {
      timestamp: new Date().toISOString(),
      level,
      component: 'electron-main',
      event,
      message: sanitizeLogText(message),
      details: sanitizeLogValue(details),
    };
    let serializedRecord = JSON.stringify(record);
    if (Buffer.byteLength(serializedRecord, 'utf-8') > MAX_LOG_RECORD_BYTES) {
      record.message = record.message.slice(0, 2000);
      record.details = { truncated: true, originalRecordBytes: Buffer.byteLength(serializedRecord, 'utf-8') };
      serializedRecord = JSON.stringify(record);
    }
    const line = `${serializedRecord}\n`;
    rotateLogIfNeeded(logFile, Buffer.byteLength(line, 'utf-8'));
    fs.appendFileSync(logFile, line, { encoding: 'utf-8' });
  } catch {
    // Fallback if disk write fails
  }
}
