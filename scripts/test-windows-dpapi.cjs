/**
 * Real Windows DPAPI Integration Test
 *
 * Runs strictly within the live Electron runtime on Windows.
 * Uses real Electron safeStorage (Windows DPAPI / CryptProtectData), NOT a mock.
 */

const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

app.whenReady().then(async () => {
  console.log('=== RUNNING REAL WINDOWS DPAPI INTEGRATION TEST ===');
  console.log('Platform:', process.platform);
  console.log('OS Release:', os.release());

  if (process.platform !== 'win32') {
    console.error('FAIL: Real DPAPI test must run on Windows.');
    process.exit(1);
  }

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (!condition) {
      console.error(`FAIL: ${message}`);
      failed++;
      throw new Error(`Assertion failed: ${message}`);
    } else {
      console.log(`PASS: ${message}`);
      passed++;
    }
  }

  try {
    // 1. Verify Windows DPAPI availability
    const isAvailable = safeStorage.isEncryptionAvailable();
    assert(isAvailable === true, 'Electron safeStorage.isEncryptionAvailable() is TRUE on Windows');

    // 2. Encryption test with synthetic credentials
    const sampleCredentials = JSON.stringify({
      accountId: 'WIN_TEST_ACC_8899',
      apiKey: 'WIN_REAL_DPAPI_SYNTHETIC_API_KEY_00112233',
      apiSecret: 'WIN_REAL_DPAPI_SYNTHETIC_SECRET_AABBCCDDEEFF',
      timestamp: new Date().toISOString(),
    });

    const encryptedBuffer = safeStorage.encryptString(sampleCredentials);
    assert(Buffer.isBuffer(encryptedBuffer), 'encryptString() returned a binary Buffer');
    assert(encryptedBuffer.length > 0, 'Encrypted buffer length > 0');

    // Verify ciphertext does not leak plaintext in raw bytes
    const rawCiphertextString = encryptedBuffer.toString('utf-8');
    assert(
      !rawCiphertextString.includes('WIN_REAL_DPAPI_SYNTHETIC_API_KEY_00112233'),
      'Ciphertext-at-rest does NOT contain plaintext API key',
    );
    assert(
      !rawCiphertextString.includes('WIN_REAL_DPAPI_SYNTHETIC_SECRET_AABBCCDDEEFF'),
      'Ciphertext-at-rest does NOT contain plaintext API secret',
    );

    // 3. Decryption test
    const decryptedString = safeStorage.decryptString(encryptedBuffer);
    assert(decryptedString === sampleCredentials, 'decryptString() successfully restored identical plaintext');

    const parsed = JSON.parse(decryptedString);
    assert(parsed.accountId === 'WIN_TEST_ACC_8899', 'Parsed payload accountId matches');
    assert(parsed.apiKey === 'WIN_REAL_DPAPI_SYNTHETIC_API_KEY_00112233', 'Parsed payload apiKey matches');

    // 4. Persistence & Restart Recovery simulation
    const testDir = path.join(app.getPath('userData'), 'dpapi_integration_test');
    fs.mkdirSync(testDir, { recursive: true });
    const testFile = path.join(testDir, `test_cred_${Date.now()}.bin`);

    // Write ciphertext to disk
    fs.writeFileSync(testFile, encryptedBuffer, { mode: 0o600 });
    assert(fs.existsSync(testFile), 'Ciphertext file written to disk');

    // Read back in isolated context
    const readBackBuf = fs.readFileSync(testFile);
    const restoredFromDisk = safeStorage.decryptString(readBackBuf);
    assert(restoredFromDisk === sampleCredentials, 'Restart recovery: restored credentials match after disk cycle');

    // 5. Tampered / Corrupted Ciphertext safe failure
    const corruptedBuf = Buffer.from(encryptedBuffer);
    // Mutate bytes in the middle of ciphertext
    corruptedBuf[Math.floor(corruptedBuf.length / 2)] ^= 0xff;
    corruptedBuf[Math.floor(corruptedBuf.length / 2) + 1] ^= 0xaa;

    let decryptionErrorCaught = false;
    try {
      safeStorage.decryptString(corruptedBuf);
    } catch (err) {
      decryptionErrorCaught = true;
    }
    assert(decryptionErrorCaught === true, 'Tampered ciphertext triggers safe DPAPI decryption rejection');

    // Cleanup test artifacts
    fs.rmSync(testDir, { recursive: true, force: true });
    assert(!fs.existsSync(testDir), 'Test artifacts cleaned up cleanly');

    console.log(`\n=== REAL WINDOWS DPAPI TEST RESULTS: ${passed} PASSED, ${failed} FAILED ===\n`);
    app.exit(0);
  } catch (err) {
    console.error('Exception during real DPAPI test:', err);
    app.exit(1);
  }
});
