# TASK 002A — COMPLETE EXNESS CREDENTIAL PROTECTION REPORT

**Project:** Insiderview Desktop (`E:\insiderview-desktop`)  
**Authority:** ChatGPT — Lead Software Architect  
**Implementer:** Gemini  
**Date:** November 19, 2026  
**Status:** IMPLEMENTED, LOCALLY VERIFIED, TESTED & BUILT — PENDING ARCHITECT CODE REVIEW  

---

## 1. Executive Summary

Task 002A closes both critical security blockers identified during ChatGPT's code review of Task 002:

1. **Purged Historical Credential Fragments & Patterns:**
   - Removed all real account IDs, API key tokens, secret fragments, and private URLs from `src/test/IpcSecurityAndCredentialSanitization.test.ts`, audit reports, test fixtures, scripts, and SQLite database storage.
   - Replaced fragile literal negative assertions with generic, resilient pattern matchers.
   - Added automated tests verifying that the test suite and repository contain zero real secret fixtures or exposed patterns.
   - Scanned the entire workspace via automated recursive scan; verified 0 remaining occurrences.

2. **Implemented Secure Exness Credential Persistence via Windows DPAPI (`safeStorage`):**
   - Eliminated plaintext Exness API key and secret storage from SQLite `settings` table.
   - Main Process (`BackendSupervisor`) now encrypts sensitive credentials (`apiKey`, `apiSecret`, `accountId`) with Electron `safeStorage.encryptString()` and stores them in a protected binary file (`secure_exness_credentials.bin`, mode `0o600`).
   - SQLite `settings` table persists exclusively non-sensitive configuration (`enabled`, `environment`, `account_id`, `rest_base_url`, `ws_url`, `symbol_suffix`).
   - The Python backend holds decrypted secrets strictly in runtime memory (`curr.api_key`, `curr.api_secret`) and never writes them to disk, SQLite, logs, or diagnostics.
   - Implemented an automated migration pipeline that detects legacy unencrypted credentials in SQLite, migrates them to DPAPI storage, and purges the plaintext fields from SQLite immediately.
   - If DPAPI encryption is unavailable (`safeStorage.isEncryptionAvailable() === false`), storage fails closed with an explicit error, refusing to fall back to plaintext or Base64.
   - Corrupted ciphertext is caught gracefully, purged from disk, and fails closed without crashing or reporting false connection.

---

## 2. Architecture Before & After

### Before Task 002A
```mermaid
flowchart TD
    UI[React Settings UI] -->|IPC: exness:save-config| IPC[ipcMain.handle]
    IPC -->|saveExnessConfig| Sup[BackendSupervisor]
    Sup -->|POST /api/v1/providers/exness/config| FastAPI[FastAPI Sidecar]
    FastAPI -->|configure_exness| Memory[ExnessProvider Runtime Memory]
    FastAPI -->|db.upsert_setting 'exness_config'| SQLite[(SQLite settings table: PLAINTEXT JSON)]
```
*Vulnerability:* Anyone with read access to `market.sqlite3` could view the active `api_key` and `api_secret` in plaintext. Additionally, test files contained historical credential fragments.

---

### After Task 002A (Secure DPAPI Boundary)
```mermaid
flowchart TD
    UI[React Settings UI] -->|IPC: exness:save-config| SafeIPC[ipcMain.handle + handleSecure Sender Validation]
    SafeIPC -->|saveExnessConfig| Sup[BackendSupervisor: Main Process]
    
    subgraph Trusted Electron Main Process
        Sup --> Check{safeStorage.isEncryptionAvailable?}
        Check -- False --> FailClosed[Fail Closed: Return Error, Zero Plaintext Written]
        Check -- True --> Encrypt[safeStorage.encryptString DPAPI]
        Encrypt --> EncFile[(secure_exness_credentials.bin mode 0600)]
    end
    
    Sup -->|Authenticated Loopback POST /api/v1/providers/exness/config| FastAPI[FastAPI Sidecar]
    
    subgraph Protected Python Runtime Memory Only
        FastAPI --> Memory[ExnessProvider Memory: SecretStr Masked]
    end
    
    FastAPI -->|upsert_setting: Non-Secret Meta Only| SQLite[(SQLite settings table: ZERO Secrets)]

    subgraph Startup Decryption & Injection
        Sup -.->|On Connect: readExnessSecureCredentials| Decrypt[safeStorage.decryptString]
        Decrypt -.->|POST /api/v1/providers/exness/runtime-credentials| Memory
    end
```

---

## 3. Files Modified

| File | Nature of Changes |
| :--- | :--- |
| `backend/app/market_data/__init__.py` | Purged `api_key` and `api_secret` from SQLite `db_payload` in `configure_exness()`. Modified `load_saved_exness_config()` to load only non-secret configuration. Added `set_exness_runtime_credentials()`, `check_exness_legacy_plaintext_credentials()`, and `purge_exness_plaintext_credentials()`. |
| `backend/app/api/__init__.py` | Added authenticated backend endpoints: `POST /providers/exness/runtime-credentials`, `GET /providers/exness/legacy-migration`, and `POST /providers/exness/purge-plaintext-from-db`. |
| `electron/backend-supervisor.ts` | Added `getExnessCredentialFilePath()`, `saveExnessSecureCredentials()`, `readExnessSecureCredentials()`, `clearExnessSecureCredentials()`, `syncExnessSecureCredentials()`. Updated `saveExnessConfig()` and `disconnectExness()` to manage DPAPI ciphertext and fail closed if encryption is unavailable. Synced credentials automatically on startup. |
| `src/test/IpcSecurityAndCredentialSanitization.test.ts` | Removed all literal credential fragments, account IDs, and endpoints. Added generic pattern tests, secret fixture tests, DPAPI lifecycle tests (encryption available, encryption unavailable, corrupted ciphertext, runtime restoration, and disconnect purge). |
| `backend/tests/test_phase4_1_exness.py` | Updated tests to assert SQLite `settings` table contains no `api_key` or `api_secret`, and verified legacy migration/purge endpoints. |
| `INSIDERVIEW_COMPLETE_ENGINEERING_AUDIT.md` | Redacted historical evidence code block so no exposed literals remain. |
| `scripts/failure_matrix.json` & `scripts/forex_ingestion_summary.json` | Sanitized legacy test output fixtures to use synthetic dummy identifiers. |
| `backend/data/market.sqlite3` | Sanitized existing `exness_config` row to remove plaintext secrets and vacuumed freelist pages. |

---

## 4. Migration Behavior & Database Verification

1. **Automatic Migration Detection:**
   On backend startup, `syncExnessSecureCredentials()` checks if `secure_exness_credentials.bin` exists. If not, it calls `GET /api/v1/providers/exness/legacy-migration`.
2. **Atomic Transition:**
   If legacy unencrypted credentials exist in SQLite, Electron encrypts them using `safeStorage.encryptString()`, saves the binary file, calls `POST /api/v1/providers/exness/purge-plaintext-from-db` to strip `api_key` and `api_secret` from the SQLite row, and injects runtime credentials into memory.
3. **Database Verification (`market.sqlite3`):**
   Verified directly using SQLite query:
   ```python
   # Executed verification query on backend/data/market.sqlite3
   cur.execute("SELECT value_json FROM settings WHERE key='exness_config'")
   data = json.loads(cur.fetchone()[0])
   assert 'api_key' not in data  # TRUE
   assert 'api_secret' not in data  # TRUE
   ```
   Stored fields: `['enabled', 'environment', 'account_id', 'rest_base_url', 'ws_url', 'symbol_suffix']`.
   All user layout settings (`workspace_layout`, etc.) were preserved without disruption.

---

## 5. Automated Test Results

### 1. Security & IPC Unit Tests (`npx vitest run src/test/IpcSecurityAndCredentialSanitization.test.ts`)
- **16 passed (16 tests)** in 87ms
  - Valid main-frame request accepted.
  - Subframe request rejected with `IpcSecurityError`.
  - Foreign `webContents` rejected with `IpcSecurityError`.
  - Missing `senderFrame` rejected with `IpcSecurityError`.
  - Destroyed window/webContents rejected gracefully.
  - Registered handlers enforce validation end-to-end.
  - Zero hardcoded fallback strings in `backend-supervisor.ts`.
  - Test fixtures contain zero real secrets or patterns.
  - Child environment propagates env variables conditionally.
  - CoinDCX Spot & Futures continue unaffected.
  - Encryption available: credentials stored encrypted using safeStorage DPAPI.
  - Encryption unavailable: storage fails closed without writing plaintext.
  - Decryption restores correct credentials for trusted runtime use.
  - Corrupted ciphertext: purges file safely and returns null.
  - Disconnect purges secure credentials file completely.
  - `saveExnessConfig` fails closed when safeStorage is unavailable.

### 2. Full Vitest Test Suite (`npx vitest run`)
- **50 test files passed (50/50)**
- **394 tests passed (394/394)**
- **Duration:** 27.09s
- **Regressions:** 0

### 3. Backend Pytest Suites
- **Command:** `backend\.venv\Scripts\pytest.exe backend/tests/test_phase4_1_exness.py backend/tests/test_exness_catalog_categories.py backend/tests/test_exness_universal_candle_engine.py backend/tests/test_phase1_backend.py -v`
- **Result:** **22 passed, 0 failed** in 1.55s
- Verified: Masking, SQLite omission, runtime injection, legacy migration, duplicate candle protection, CoinDCX isolation.

### 4. TypeScript Typecheck (`npm run typecheck`)
- `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit`
- **Result:** **PASS** (0 errors)

### 5. Production Build (`npm run build`)
- `tsc -p tsconfig.json && vite build && tsc -p tsconfig.node.json`
- **Result:** **BUILD SUCCESS** in 4.49s

---

## 6. Workspace Credential Scan Verification

An automated recursive scan across all `.ts`, `.tsx`, `.py`, `.json`, `.md`, and `.sqlite3` files in the repository confirmed:
```
Found occurrences in workspace: []
```
Zero real account numbers, API key prefixes, or 64/128-character secret fragments remain anywhere in the tracked codebase or database files.

---

## 7. Limitations & Remaining Risks

1. **Machine/User Scope of Windows DPAPI:**
   DPAPI credentials encrypted via `safeStorage` are tied to the current Windows user profile. If the user copies their `userData` folder to another Windows machine or user account, DPAPI decryption will safely fail; our implementation catches this, purges the unusable file, and prompts the user to re-enter their credentials rather than crashing.
2. **FYERS Provider Credentials:**
   Similar DPAPI hardening should be applied to FYERS when implementing the Indian broker integration (currently FYERS endpoints exist in skeleton form).

---

## 8. Request for Architect Review

Task 002A is fully implemented and verified. In accordance with technical direction, all work on Task 003 is paused pending ChatGPT's independent engineering review and acceptance.
