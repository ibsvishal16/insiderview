import { describe, expect, it } from 'vitest';
import { rotateLogIfNeeded, sanitizeLogText, sanitizeLogValue } from '../../electron/logger';

describe('Electron structured log secret redaction', () => {
  it('redacts credentials in URLs, authorization headers, and inline error text', () => {
    const sanitized = sanitizeLogText(
      'Blocked https://provider.invalid/path?token=URL_SECRET&mode=live ' +
      'Authorization: Basic AUTH_SECRET api_secret=INLINE_SECRET',
    );

    expect(sanitized).not.toContain('URL_SECRET');
    expect(sanitized).not.toContain('AUTH_SECRET');
    expect(sanitized).not.toContain('INLINE_SECRET');
    expect(sanitized).toContain('mode=live');
  });

  it('redacts sensitive nested fields while preserving non-secret diagnostics', () => {
    const sanitized = sanitizeLogValue({
      apiKey: 'API_KEY_SECRET',
      nested: {
        refreshToken: 'REFRESH_SECRET',
        pin: 'PIN_SECRET',
        state: 'connected',
      },
      appId: 'PUBLIC_APP_ID',
    });
    const serialized = JSON.stringify(sanitized);

    for (const secret of ['API_KEY_SECRET', 'REFRESH_SECRET', 'PIN_SECRET']) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('PUBLIC_APP_ID');
    expect(serialized).toContain('connected');
  });

  it('rotates the active file and bounds the retained backup count before append', () => {
    const files = new Map<string, string>([
      ['electron.jsonl', 'current'],
      ['electron.jsonl.1', 'older-1'],
      ['electron.jsonl.2', 'older-2'],
    ]);
    const operations = {
      existsSync: (file: string) => files.has(file),
      statSync: (file: string) => ({ size: Buffer.byteLength(files.get(file) ?? '') }),
      unlinkSync: (file: string) => { files.delete(file); },
      renameSync: (source: string, destination: string) => {
        const contents = files.get(source);
        if (contents === undefined) throw new Error('missing test file');
        files.set(destination, contents);
        files.delete(source);
      },
    } as unknown as Parameters<typeof rotateLogIfNeeded>[2];

    rotateLogIfNeeded('electron.jsonl', 5, operations, 10, 2);

    expect(files.get('electron.jsonl.1')).toBe('current');
    expect(files.get('electron.jsonl.2')).toBe('older-1');
    expect(files.has('electron.jsonl.3')).toBe(false);
    expect(files.has('electron.jsonl')).toBe(false);
  });
});
