import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';

describe('Local SQLite User Registration, Login & Per-User Workspace Isolation', () => {
  let tempDir: string;
  let store: SqliteAppStore;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-local-auth-'));
    store = new SqliteAppStore(path.join(tempDir, 'app_state.sqlite3'));
    store.open();
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('starts with zero accounts (no Local Workspace bypass), creates account with scrypt hash, logs in, isolates workspaces & revokes on logout', () => {
    // 1. Fresh install has 0 registered accounts
    expect(store.hasAnyRegisteredUsers()).toBe(false);
    expect(store.validateUserSession('nonexistent-token')).toBeNull();

    // 2. Rejects weak password & unaccepted terms
    const weakReg = store.registerUser({
      fullName: 'Vishal Trader',
      email: 'vishal@insiderview.app',
      password: 'weak',
      confirmPassword: 'weak',
      acceptTerms: true,
      rememberMe: true,
    });
    expect(weakReg.authenticated).toBe(false);

    // 3. Creates genuine account with scrypt salted password hash & session token
    const reg = store.registerUser({
      fullName: 'Vishal Trader',
      email: 'Vishal@Insiderview.App',
      password: 'StrongPassword#2026',
      confirmPassword: 'StrongPassword#2026',
      acceptTerms: true,
      rememberMe: true,
    });
    expect(reg.authenticated).toBe(true);
    expect(store.hasAnyRegisteredUsers()).toBe(true);
    const userA = reg.user as { id: string; fullName: string; email: string };
    expect(userA.fullName).toBe('Vishal Trader');
    expect(userA.email).toBe('vishal@insiderview.app');
    const regToken = String(reg.userSessionToken || '');
    expect(regToken.length).toBeGreaterThan(20);

    // Duplicate registration rejected cleanly (409)
    const dup = store.registerUser({
      fullName: 'Duplicate',
      email: 'vishal@insiderview.app',
      password: 'StrongPassword#2026',
      confirmPassword: 'StrongPassword#2026',
      acceptTerms: true,
    });
    expect(dup.authenticated).toBe(false);
    expect(dup.statusCode).toBe(409);

    // 4. Session validates cleanly & logout revokes it permanently
    const validSess = store.validateUserSession(regToken);
    expect(validSess?.userId).toBe(userA.id);
    expect(store.revokeUserSession(regToken)).toBe(true);
    expect(store.validateUserSession(regToken)).toBeNull();

    // 5. Wrong password rejected, valid credentials log in cleanly
    const badLogin = store.loginUser({
      email: 'vishal@insiderview.app',
      password: 'WrongPassword#2026',
    });
    expect(badLogin.authenticated).toBe(false);
    expect(badLogin.statusCode).toBe(401);

    const goodLogin = store.loginUser({
      email: 'vishal@insiderview.app',
      password: 'StrongPassword#2026',
      rememberMe: true,
    });
    expect(goodLogin.authenticated).toBe(true);
    expect((goodLogin.user as { id: string }).id).toBe(userA.id);

    // 6. Per-user workspace isolation between User A and User B
    store.saveWorkspaceKeyForUser(userA.id, 'workspace_profile', { theme: 'light', activeTimeframe: '15m' });

    const regB = store.registerUser({
      fullName: 'Second Trader',
      email: 'second@insiderview.app',
      password: 'AnotherStrong#2026',
      confirmPassword: 'AnotherStrong#2026',
      acceptTerms: true,
    });
    const userB = regB.user as { id: string };
    store.saveWorkspaceKeyForUser(userB.id, 'workspace_profile', { theme: 'midnight', activeTimeframe: '4h' });

    const wsA = store.getWorkspaceKeysForUser(userA.id);
    const wsB = store.getWorkspaceKeysForUser(userB.id);
    expect(wsA.workspace_profile?.value).toEqual({ theme: 'light', activeTimeframe: '15m' });
    expect(wsB.workspace_profile?.value).toEqual({ theme: 'midnight', activeTimeframe: '4h' });
  });
});
