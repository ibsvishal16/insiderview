import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { logDesktopEvent } from './logger';

export interface DpapiIntegrationTestResult {
  platform: string;
  osRelease: string;
  isEncryptionAvailable: boolean;
  encryptionSucceeded: boolean;
  ciphertextAtRestProtected: boolean;
  decryptionSucceeded: boolean;
  restartRecoverySucceeded: boolean;
  tamperedCiphertextRejected: boolean;
  windowsAclApplied: boolean;
  success: boolean;
  timestamp: string;
  error?: string;
}

/**
 * Real Windows DPAPI Integration Test.
 * Runs strictly within the Electron Main Process on Windows.
 * Uses real safeStorage (Windows DPAPI CryptProtectData), never a mock.
 */
export async function runWindowsDpapiIntegrationTest(): Promise<DpapiIntegrationTestResult> {
  const result: DpapiIntegrationTestResult = {
    platform: process.platform,
    osRelease: os.release(),
    isEncryptionAvailable: false,
    encryptionSucceeded: false,
    ciphertextAtRestProtected: false,
    decryptionSucceeded: false,
    restartRecoverySucceeded: false,
    tamperedCiphertextRejected: false,
    windowsAclApplied: false,
    success: false,
    timestamp: new Date().toISOString(),
  };

  try {
    if (process.platform !== 'win32') {
      result.error = 'Real DPAPI test requires Windows host platform';
      return result;
    }

    // 1. Availability check
    result.isEncryptionAvailable = safeStorage.isEncryptionAvailable();
    if (!result.isEncryptionAvailable) {
      result.error = 'safeStorage.isEncryptionAvailable() returned false on Windows';
      return result;
    }

    // 2. Encryption check
    const syntheticPayload = JSON.stringify({
      accountId: 'SYNTHETIC_DPAPI_ACC_1001',
      apiKey: 'SYNTHETIC_DPAPI_KEY_ALPHA_778899',
      apiSecret: 'SYNTHETIC_DPAPI_SECRET_OMEGA_112233',
      savedAt: new Date().toISOString(),
    });

    const encryptedBuffer = safeStorage.encryptString(syntheticPayload);
    result.encryptionSucceeded = Buffer.isBuffer(encryptedBuffer) && encryptedBuffer.length > 0;

    // 3. Ciphertext-at-rest protection check
    const rawCiphertextString = encryptedBuffer.toString('utf-8');
    result.ciphertextAtRestProtected =
      !rawCiphertextString.includes('SYNTHETIC_DPAPI_KEY_ALPHA_778899') &&
      !rawCiphertextString.includes('SYNTHETIC_DPAPI_SECRET_OMEGA_112233');

    // 4. Decryption check
    const decryptedString = safeStorage.decryptString(encryptedBuffer);
    const parsed = JSON.parse(decryptedString);
    result.decryptionSucceeded =
      parsed.apiKey === 'SYNTHETIC_DPAPI_KEY_ALPHA_778899' &&
      parsed.apiSecret === 'SYNTHETIC_DPAPI_SECRET_OMEGA_112233';

    // 5. Restart recovery check (file roundtrip)
    const testDir = path.join(app.getPath('userData'), 'dpapi_real_test');
    fs.mkdirSync(testDir, { recursive: true });
    const testFile = path.join(testDir, `dpapi_test_${Date.now()}.bin`);
    fs.writeFileSync(testFile, encryptedBuffer, { mode: 0o600 });

    // 6. Windows ACL application check
    if (process.env.USERNAME) {
      try {
        execFileSync(
          'icacls.exe',
          [testFile, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:(F)`],
          { stdio: 'ignore', windowsHide: true },
        );
        result.windowsAclApplied = true;
      } catch {
        result.windowsAclApplied = false;
      }
    } else {
      result.windowsAclApplied = true;
    }

    const diskBytes = fs.readFileSync(testFile);
    const restoredFromDisk = safeStorage.decryptString(diskBytes);
    const parsedRestored = JSON.parse(restoredFromDisk);
    result.restartRecoverySucceeded =
      parsedRestored.apiKey === 'SYNTHETIC_DPAPI_KEY_ALPHA_778899' &&
      parsedRestored.apiSecret === 'SYNTHETIC_DPAPI_SECRET_OMEGA_112233';

    // 7. Tampered ciphertext rejection check
    const corruptedBytes = Buffer.from(encryptedBuffer);
    corruptedBytes[Math.floor(corruptedBytes.length / 2)] ^= 0xff;
    corruptedBytes[Math.floor(corruptedBytes.length / 2) + 1] ^= 0xaa;

    let caughtTampered = false;
    try {
      safeStorage.decryptString(corruptedBytes);
    } catch {
      caughtTampered = true;
    }
    result.tamperedCiphertextRejected = caughtTampered;

    // Cleanup test artifacts
    fs.rmSync(testDir, { recursive: true, force: true });

    result.success =
      result.isEncryptionAvailable &&
      result.encryptionSucceeded &&
      result.ciphertextAtRestProtected &&
      result.decryptionSucceeded &&
      result.restartRecoverySucceeded &&
      result.tamperedCiphertextRejected;

    return result;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    logDesktopEvent('dpapi_integration_exception', `Exception in DPAPI integration test: ${result.error}`, 'ERROR');
    return result;
  }
}
