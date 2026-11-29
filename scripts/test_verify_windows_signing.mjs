import assert from 'node:assert/strict';
import test from 'node:test';
import { getWindowsSigningLink, verifyWindowsSigningConfig } from './verify-windows-signing.mjs';

test('accepts the Windows-specific signing link without exposing it', () => {
  assert.equal(getWindowsSigningLink({ WIN_CSC_LINK: '  certs/release.pfx  ' }), 'certs/release.pfx');
  assert.doesNotThrow(() => verifyWindowsSigningConfig({ WIN_CSC_LINK: 'release-cert' }));
});

test('accepts electron-builder generic signing link as fallback', () => {
  assert.equal(getWindowsSigningLink({ CSC_LINK: 'https://signing.example.invalid/certificate' }), 'https://signing.example.invalid/certificate');
  assert.doesNotThrow(() => verifyWindowsSigningConfig({ CSC_LINK: 'release-cert' }));
  assert.equal(getWindowsSigningLink({ WIN_CSC_LINK: ' ', CSC_LINK: 'generic-cert' }), 'generic-cert');
});

test('rejects missing or blank signing configuration', () => {
  assert.throws(() => verifyWindowsSigningConfig({}), /code signing is required/i);
  assert.throws(() => verifyWindowsSigningConfig({ WIN_CSC_LINK: '  ', CSC_LINK: '' }), /code signing is required/i);
});
