# INSIDERVIEW — ROOT-CAUSE AUDIT REPORT
## Persistent Login, Startup Splash & 0–100% Loading Experience (BUG-AUTH-SPLASH-001)

**Task ID:** BUG-AUTH-SPLASH-001  
**Component:** Electron Startup / Authentication Routing / Loading Splash  
**Priority:** HIGH  
**Type:** Architectural & UX Defect Audit  
**Status:** AUDIT COMPLETED  
**Current Stabilization Progress:** 65.00% (STRICTLY PRESERVED)  
**Legacy Development Baseline:** 46.00% (STRICTLY LOCKED)  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  

---

## 1. Executive Summary & Defect Statement

The Insiderview Desktop application currently exhibits an unpolished and jarring startup experience for returning users:
1. **Login Screen Flash:** Even when a user previously logged in with "Remember Me" enabled, launching the application causes the Login / Create Account screen (`AuthScreen.tsx`) to immediately mount and display. After a variable delay of 1 to 5+ seconds (while Electron sidecar IPC initializes and validates the session against SQLite), the Login screen abruptly disappears and is replaced by the Chart Workspace.
2. **Missing Brand Launch Splash:** Unlike modern desktop trading terminals or high-performance gaming launch screens, there is no branded full-screen splash featuring the Insiderview brand logo, tagline, or real asynchronous progress tracking.
3. **Insecure Storage Fallback:** Inspection of `electron/backend-supervisor.ts` revealed that if `safeStorage.isEncryptionAvailable()` returns false, the application falls back to storing credentials in plaintext Base64 (`RAW_B64:`), violating strict security specifications prohibiting plaintext session persistence.
4. **Ungated Startup Workflows:** Startup tasks (catalog ingestion, session checks, workspace layout fetching, and scanner leases) run uncoordinated in competing `useEffect` hooks rather than following a unified, deterministic startup progression.

---

## 2. In-Depth Root-Cause Analysis

### 2.1. Why the Login Screen Flashes on Startup
In `src/App.tsx`, lines 396–398:
```tsx
if (hasAuthBridge && authState !== 'AUTHENTICATED') {
  return <AuthScreen />;
}
```
In `src/store/useAppStore.ts`, line 1413:
```typescript
authState: 'CHECKING',
```
When `App.tsx` first mounts:
1. `hasAuthBridge` evaluates to `true` (via `Boolean(window.insiderview?.auth)`).
2. `authState` is initialized to `'CHECKING'`.
3. Because `'CHECKING' !== 'AUTHENTICATED'`, the conditional expression evaluates to `true`.
4. React immediately mounts and renders `<AuthScreen />`.
5. Simultaneously, `useEffect` triggers `syncBackendAndCatalog()`, which asynchronously polls `window.insiderview.system.getStatus()`.
6. Once the Python backend reaches `CONNECTED` status, it dispatches `getAuthSession()`.
7. When `getAuthSession()` returns `authenticated: true`, `setAuthenticatedSession` updates `authState` to `'AUTHENTICATED'`.
8. React unmounts `<AuthScreen />` and mounts `<div className="app-shell">`.

**Result:** The user is visually exposed to the Login screen every single time the app launches, creating the false perception that their session was lost or that the app is unresponsive.

---

### 2.2. Insecure Storage Plaintext Fallback Defect
In `electron/backend-supervisor.ts`, lines 1852–1866:
```typescript
private persistRememberedToken(rawToken: string): void {
  const filePath = this.getRememberFilePath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(rawToken);
      fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
    } else {
      const plainB64 = Buffer.from(`RAW_B64:${Buffer.from(rawToken, 'utf-8').toString('base64')}`, 'utf-8');
      fs.writeFileSync(filePath, plainB64, { mode: 0o600 });
    }
  } catch (err) { ... }
}
```
- In environments where OS-protected DPAPI/safeStorage encryption is unavailable or fails, writing a `RAW_B64:` token to `auth_remembered_session.bin` creates an unencrypted credential vector.
- **Remediation Requirement:** Remove the `RAW_B64:` fallback entirely. If OS encryption is unavailable, fail safely without persisting credentials in plaintext, and discard any existing insecure `RAW_B64:` files upon discovery.

---

### 2.3. Startup Asynchrony & Absence of Progress Coordination
The application startup involves 7 discrete asynchronous stages:
1. **Electron & Preload Bridge Verification:** Checking `window.insiderview` API surface.
2. **Backend Process Spawn & Health Handshake:** Waiting for FastAPI loopback binding on dynamic port.
3. **Secure Session Retrieval & SQLite Verification:** Invoking IPC `auth:get-session` and validating against `sessions` table.
4. **User Workspace Profile & Preferences Deserialization:** Extracting theme, watchlists, and layout from `workspace_settings`.
5. **Chart Engine Configuration:** Restoring multi-tab layout, primary series, indicators, and drawings.
6. **Watchlists & Declarative Scanner Setup:** Restoring user-defined watchlists and active scanner strategies.
7. **Renderer Readiness & Terminal Finalization:** Fetching the verified instrument catalog and mounting the primary viewport.

Currently, these operations execute without centralized coordination. If any network or process delay occurs, the user is left looking at an unresponsive screen or an empty chart slot.

---

## 3. Brand Identity & Visual Assets Audit

An audit of the Insiderview visual branding confirmed:
- **Logo Mark:** The authentic brand mark is an icon badge containing the `Activity` glyph (representing live order flow and market pulse) with a rich cyan-to-blue gradient:
  - Background: `linear-gradient(135deg, #2962ff, #1e53e5)`
  - Icon: Lucide `Activity` in white (`#FFFFFF`) with 2.5px stroke.
- **Product Title:** `INSIDERVIEW`
- **Official Tagline:** *"See the Flow. Understand the Market."*
- **Theme Palette:**
  - Dark Canvas: `#0d1117` / `#131722`
  - Accent Primary: `#2962ff`
  - Accent Cyan: `#06b6d4`
  - Muted Borders: `#1e293b`
  - Text Primary: `#ffffff`, Text Secondary: `#94a3b8`

---

## 4. Architectural Remediation Plan

1. **Implement `StartupSplash.tsx`:**
   - Full-screen container with deep dark background and subtle radial gradient glow.
   - Centered Insiderview brand mark, title, and official tagline.
   - 0–100% animated progress bar with glowing leading edge and numeric counter.
   - Dynamic status messages tied to real asynchronous lifecycle stages.
   - Error banner with "Retry" action for recoverable backend startup failures.
   - Smooth 300ms fade-out transition upon 100% completion.

2. **Refactor Startup State Machine in `App.tsx`:**
   - Define explicit states: `CHECKING` (showing Splash), `AUTHENTICATED` (showing Workspace), and `UNAUTHENTICATED` (showing AuthScreen).
   - Under `CHECKING`, `<StartupSplash />` mounts immediately.
   - If session is valid: progress advances from 0% to 100% across the 7 stages; upon reaching 100%, state transitions to `AUTHENTICATED`. `<AuthScreen />` is never rendered.
   - If session is invalid: splash determines absence of session and cleanly transitions to `UNAUTHENTICATED` with zero flash.

3. **Harden `electron/backend-supervisor.ts`:**
   - Eliminate `RAW_B64:` plaintext fallback.
   - Only write encrypted session tokens via `safeStorage.encryptString()`.
   - Purge any legacy `RAW_B64:` files found on disk.

4. **Verify Dedicated Test Suite:**
   - Author `src/test/PersistentLoginSplash.test.tsx` verifying all 20 required interaction scenarios.
