"""User Authentication, Argon2id Hashing & Cloud-Sync-Ready Workspace Repositories.

Architecture Note (Cloud-Sync Preparation):
- Repository and AuthProvider interfaces (`UserRepository`, `SessionRepository`,
  `WorkspaceSettingsRepository`, `AuthProviderInterface`) decouple local SQLite
  storage from future remote authentication and encrypted cloud settings sync.
- Each user workspace entry tracks monotonic `version` and UTC `updatedAt`
  timestamps to support future optimistic conflict resolution.
- Currently ONLY local SQLite authentication (`LocalSQLiteAuthProvider`) is
  active; no remote authentication or cloud sync provider is configured yet.
"""

from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from datetime import datetime, timedelta, timezone
import hashlib
import re
import secrets
import sqlite3
from typing import Any
import uuid

from argon2 import PasswordHasher, Type as Argon2Type
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from pydantic import BaseModel

from app.db import DatabaseManager
from app.diagnostics import log_event

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")

REMEMBER_ME_TTL_DAYS = 30
SESSION_ONLY_TTL_HOURS = 12

# Argon2id configuration (OWASP-recommended memory-hard parameters)
_PASSWORD_HASHER = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=2,
    hash_len=32,
    salt_len=16,
    type=Argon2Type.ID,
)

# Pre-computed Argon2id dummy hash used so missing-email logins incur similar verification cost
_DUMMY_ARGON2_HASH = _PASSWORD_HASHER.hash("InsiderviewDummyTimingGuard!2026")


def hash_session_token(raw_token: str) -> str:
    """Return a SHA-256 hex digest of a session token (never store raw tokens in SQLite)."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def hash_password_argon2id(password: str) -> str:
    """Hash a user password with Argon2id and a unique random salt."""
    return _PASSWORD_HASHER.hash(password)


def verify_password_argon2id(password: str, stored_hash: str) -> bool:
    """Verify a password against a stored Argon2id hash."""
    try:
        return bool(_PASSWORD_HASHER.verify(stored_hash, password))
    except (VerifyMismatchError, InvalidHashError, Exception):
        return False


def normalize_email(email: str) -> str:
    return email.strip().lower()


def validate_email_format(email: str) -> str:
    cleaned = normalize_email(email)
    if not cleaned or len(cleaned) > 160 or not EMAIL_REGEX.match(cleaned):
        raise ValueError("Please enter a valid email address.")
    return cleaned


def validate_full_name(full_name: str) -> str:
    cleaned = " ".join(full_name.strip().split())
    if len(cleaned) < 2 or len(cleaned) > 80:
        raise ValueError("Full name must be between 2 and 80 characters.")
    return cleaned


def validate_password_strength(password: str) -> None:
    if len(password) < 8 or len(password) > 128:
        raise ValueError("Password must be between 8 and 128 characters.")
    if not any(c.isupper() for c in password):
        raise ValueError("Password must include at least one uppercase letter.")
    if not any(c.islower() for c in password):
        raise ValueError("Password must include at least one lowercase letter.")
    if not any(c.isdigit() for c in password):
        raise ValueError("Password must include at least one numeric digit.")
    if not any(not c.isalnum() for c in password):
        raise ValueError("Password must include at least one special character.")


class AuthError(Exception):
    """Domain error with explicit HTTP status code for authentication flows."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class AuthenticatedUser(BaseModel):
    id: str
    fullName: str
    email: str
    termsAcceptedAt: str
    termsVersion: str
    isActive: bool
    createdAt: str
    updatedAt: str
    lastLoginAt: str | None = None
    version: int = 1


# ---------------------------------------------------------------------------
# Cloud-Sync-Ready Repository & Provider Interfaces
# ---------------------------------------------------------------------------


class UserRepository(ABC):
    @abstractmethod
    async def create_user(
        self,
        *,
        user_id: str,
        full_name: str,
        email: str,
        password_hash: str,
        terms_accepted_at: str,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def get_user_by_email(self, email: str) -> dict[str, Any] | None: ...

    @abstractmethod
    async def get_user_by_id(self, user_id: str) -> dict[str, Any] | None: ...

    @abstractmethod
    async def update_last_login(self, user_id: str) -> str: ...


class SessionRepository(ABC):
    @abstractmethod
    async def create_session(
        self,
        *,
        session_id: str,
        user_id: str,
        token_hash: str,
        remember_me: bool,
        expires_at: str,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def get_by_token_hash(self, token_hash: str) -> dict[str, Any] | None: ...

    @abstractmethod
    async def touch(self, session_id: str) -> None: ...

    @abstractmethod
    async def revoke_by_token_hash(self, token_hash: str) -> bool: ...


class WorkspaceSettingsRepository(ABC):
    @abstractmethod
    async def get_setting(self, user_id: str, key: str) -> dict[str, Any] | None: ...

    @abstractmethod
    async def get_all_settings(self, user_id: str) -> dict[str, Any]: ...

    @abstractmethod
    async def upsert_setting(
        self,
        *,
        user_id: str,
        key: str,
        value: dict[str, Any],
        category: str = "workspace",
        expected_version: int | None = None,
    ) -> dict[str, Any]: ...


class AuthProviderInterface(ABC):
    """Abstract authentication provider enabling future remote cloud swap."""

    provider_name: str = "LOCAL_SQLITE"

    @abstractmethod
    async def register(
        self,
        *,
        full_name: str,
        email: str,
        password: str,
        confirm_password: str,
        accept_terms: bool,
        remember_me: bool = False,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def login(
        self,
        *,
        email: str,
        password: str,
        remember_me: bool = False,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def validate_session(self, raw_token: str) -> dict[str, Any]: ...

    @abstractmethod
    async def logout(self, raw_token: str) -> bool: ...


# ---------------------------------------------------------------------------
# Local SQLite Concrete Implementations
# ---------------------------------------------------------------------------


class SQLiteUserRepository(UserRepository):
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    async def create_user(
        self,
        *,
        user_id: str,
        full_name: str,
        email: str,
        password_hash: str,
        terms_accepted_at: str,
    ) -> dict[str, Any]:
        return await self.db.create_user(
            user_id=user_id,
            full_name=full_name,
            email=email,
            password_hash=password_hash,
            terms_accepted_at=terms_accepted_at,
        )

    async def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        return await self.db.get_user_by_email(email)

    async def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        return await self.db.get_user_by_id(user_id)

    async def update_last_login(self, user_id: str) -> str:
        return await self.db.update_user_last_login(user_id)


class SQLiteSessionRepository(SessionRepository):
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    async def create_session(
        self,
        *,
        session_id: str,
        user_id: str,
        token_hash: str,
        remember_me: bool,
        expires_at: str,
    ) -> dict[str, Any]:
        return await self.db.create_user_session(
            session_id=session_id,
            user_id=user_id,
            token_hash=token_hash,
            remember_me=remember_me,
            expires_at=expires_at,
        )

    async def get_by_token_hash(self, token_hash: str) -> dict[str, Any] | None:
        return await self.db.get_session_by_token_hash(token_hash)

    async def touch(self, session_id: str) -> None:
        await self.db.touch_user_session(session_id)

    async def revoke_by_token_hash(self, token_hash: str) -> bool:
        return await self.db.revoke_session_by_token_hash(token_hash)


class SQLiteWorkspaceSettingsRepository(WorkspaceSettingsRepository):
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    async def get_setting(self, user_id: str, key: str) -> dict[str, Any] | None:
        return await self.db.get_user_workspace_setting(user_id, key)

    async def get_all_settings(self, user_id: str) -> dict[str, Any]:
        return await self.db.get_all_user_workspace_settings(user_id)

    async def upsert_setting(
        self,
        *,
        user_id: str,
        key: str,
        value: dict[str, Any],
        category: str = "workspace",
        expected_version: int | None = None,
    ) -> dict[str, Any]:
        return await self.db.upsert_user_workspace_setting(
            user_id=user_id,
            setting_key=key,
            value=value,
            category=category,
            expected_version=expected_version,
        )


def _public_user_view(user: dict[str, Any]) -> dict[str, Any]:
    """Strip sensitive credential hashes before returning user metadata."""
    return {
        "id": user["id"],
        "fullName": user["fullName"],
        "email": user["email"],
        "termsAcceptedAt": user["termsAcceptedAt"],
        "termsVersion": user.get("termsVersion", "1.0"),
        "isActive": user.get("isActive", True),
        "createdAt": user["createdAt"],
        "updatedAt": user["updatedAt"],
        "lastLoginAt": user.get("lastLoginAt"),
        "version": user.get("version", 1),
    }


def _parse_iso_utc(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


class LocalSQLiteAuthProvider(AuthProviderInterface):
    """Local offline-first authentication & workspace service backed by SQLite."""

    provider_name = "LOCAL_SQLITE"

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db
        self.users = SQLiteUserRepository(db)
        self.sessions = SQLiteSessionRepository(db)
        self.workspace = SQLiteWorkspaceSettingsRepository(db)
        # Argon2id uses 64 MiB per operation; bound parallel work while keeping it off the event loop.
        self._password_work_gate = asyncio.Semaphore(1)

    async def _hash_password(self, password: str) -> str:
        async with self._password_work_gate:
            return await asyncio.to_thread(hash_password_argon2id, password)

    async def _verify_password(self, password: str, stored_hash: str) -> bool:
        async with self._password_work_gate:
            return await asyncio.to_thread(verify_password_argon2id, password, stored_hash)

    async def register(
        self,
        *,
        full_name: str,
        email: str,
        password: str,
        confirm_password: str,
        accept_terms: bool,
        remember_me: bool = False,
    ) -> dict[str, Any]:
        try:
            clean_name = validate_full_name(full_name)
            clean_email = validate_email_format(email)
            validate_password_strength(password)
        except ValueError as exc:
            raise AuthError(400, str(exc)) from exc

        if password != confirm_password:
            raise AuthError(400, "Passwords do not match.")
        if not accept_terms:
            raise AuthError(400, "You must accept the Terms of Use to create an account.")

        existing = await self.users.get_user_by_email(clean_email)
        if existing is not None:
            raise AuthError(409, "An account with this email address already exists.")

        user_id = str(uuid.uuid4())
        pw_hash = await self._hash_password(password)
        now_iso = datetime.now(timezone.utc).isoformat()

        try:
            created = await self.users.create_user(
                user_id=user_id,
                full_name=clean_name,
                email=clean_email,
                password_hash=pw_hash,
                terms_accepted_at=now_iso,
            )
        except sqlite3.IntegrityError as exc:
            raise AuthError(409, "An account with this email address already exists.") from exc

        last_login = await self.users.update_last_login(user_id)
        created["lastLoginAt"] = last_login

        session_bundle = await self._issue_session(user_id=user_id, remember_me=remember_me)
        legacy = await self.db.get_legacy_anonymous_settings()
        workspace_settings = await self.workspace.get_all_settings(user_id)

        log_event(
            "user_account_created",
            f"Created local user account {user_id}",
            details={"user_id": user_id, "provider": self.provider_name},
        )
        return {
            "authenticated": True,
            "authProvider": self.provider_name,
            "cloudSyncActive": False,
            "user": _public_user_view(created),
            "userSessionToken": session_bundle["rawToken"],
            "expiresAt": session_bundle["expiresAt"],
            "rememberMe": remember_me,
            "legacyImportAvailable": bool(legacy),
            "legacyKeys": sorted(legacy.keys()),
            "workspace": workspace_settings,
        }

    async def login(
        self,
        *,
        email: str,
        password: str,
        remember_me: bool = False,
    ) -> dict[str, Any]:
        try:
            clean_email = validate_email_format(email)
        except ValueError as exc:
            raise AuthError(400, str(exc)) from exc

        if not password:
            raise AuthError(400, "Password is required.")

        user_row = await self.users.get_user_by_email(clean_email)
        if user_row is None:
            await self._verify_password(password, _DUMMY_ARGON2_HASH)
            log_event(
                "user_login_failed",
                "Rejected login for unknown email",
                level=30,
                details={"reason": "unknown_email"},
            )
            raise AuthError(401, "Invalid email address or password.")

        if not user_row.get("isActive", True):
            raise AuthError(403, "This user account is disabled.")

        if not await self._verify_password(password, user_row["passwordHash"]):
            log_event(
                "user_login_failed",
                f"Rejected login for user {user_row['id']} due to invalid password",
                level=30,
                details={"user_id": user_row["id"], "reason": "bad_password"},
            )
            raise AuthError(401, "Invalid email address or password.")

        last_login = await self.users.update_last_login(user_row["id"])
        user_row["lastLoginAt"] = last_login

        session_bundle = await self._issue_session(user_id=user_row["id"], remember_me=remember_me)
        workspace_settings = await self.workspace.get_all_settings(user_row["id"])
        legacy = (
            await self.db.get_legacy_anonymous_settings()
            if not workspace_settings
            else {}
        )

        log_event(
            "user_login_succeeded",
            f"User {user_row['id']} signed in",
            details={"user_id": user_row["id"], "remember_me": remember_me},
        )
        return {
            "authenticated": True,
            "authProvider": self.provider_name,
            "cloudSyncActive": False,
            "user": _public_user_view(user_row),
            "userSessionToken": session_bundle["rawToken"],
            "expiresAt": session_bundle["expiresAt"],
            "rememberMe": remember_me,
            "legacyImportAvailable": bool(legacy),
            "legacyKeys": sorted(legacy.keys()),
            "workspace": workspace_settings,
        }

    async def validate_session(self, raw_token: str) -> dict[str, Any]:
        cleaned = raw_token.strip()
        if not cleaned or len(cleaned) < 20:
            raise AuthError(401, "Missing or invalid user session token.")

        record = await self.sessions.get_by_token_hash(hash_session_token(cleaned))
        if record is None:
            raise AuthError(401, "User session does not exist or has expired.")

        sess = record["session"]
        user = record["user"]
        if sess["revokedAt"] is not None:
            raise AuthError(401, "User session has been logged out.")
        if not user.get("isActive", True):
            raise AuthError(403, "This user account is disabled.")

        now_utc = datetime.now(timezone.utc)
        expires_dt = _parse_iso_utc(sess["expiresAt"])
        if now_utc >= expires_dt:
            await self.sessions.revoke_by_token_hash(hash_session_token(cleaned))
            raise AuthError(401, "User session has expired. Please sign in again.")

        await self.sessions.touch(sess["id"])
        workspace_settings = await self.workspace.get_all_settings(user["id"])
        legacy = (
            await self.db.get_legacy_anonymous_settings()
            if not workspace_settings
            else {}
        )

        return {
            "authenticated": True,
            "authProvider": self.provider_name,
            "cloudSyncActive": False,
            "user": _public_user_view(user),
            "expiresAt": sess["expiresAt"],
            "rememberMe": sess["rememberMe"],
            "legacyImportAvailable": bool(legacy),
            "legacyKeys": sorted(legacy.keys()),
            "workspace": workspace_settings,
        }

    async def logout(self, raw_token: str) -> bool:
        cleaned = raw_token.strip()
        if not cleaned:
            return False
        revoked = await self.sessions.revoke_by_token_hash(hash_session_token(cleaned))
        if revoked:
            log_event("user_logout", "Revoked user session token")
        return revoked

    async def _issue_session(self, *, user_id: str, remember_me: bool) -> dict[str, Any]:
        raw_token = secrets.token_urlsafe(32)
        session_id = str(uuid.uuid4())
        ttl = (
            timedelta(days=REMEMBER_ME_TTL_DAYS)
            if remember_me
            else timedelta(hours=SESSION_ONLY_TTL_HOURS)
        )
        expires_at = (datetime.now(timezone.utc) + ttl).isoformat()
        await self.sessions.create_session(
            session_id=session_id,
            user_id=user_id,
            token_hash=hash_session_token(raw_token),
            remember_me=remember_me,
            expires_at=expires_at,
        )
        return {
            "sessionId": session_id,
            "rawToken": raw_token,
            "expiresAt": expires_at,
        }
