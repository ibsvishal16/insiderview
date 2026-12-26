package com.insiderview.mobile;

import static org.junit.Assert.*;

import java.net.URI;
import org.junit.Test;

/**
 * JVM Unit Tests for InsiderviewNativePlugin security invariants:
 * - Play App Signing vs Direct release certificate pinning logic
 * - Hop-aware APK/SHA-256 update URL allowlisting
 * - SHA256SUMS.txt manifest parsing
 * - HTTPS-only external browser URL guard
 * - PNG magic-byte verification
 */
public class InsiderviewNativeSecurityUnitTest {

    private static final String CERT_A =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private static final String CERT_B =
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    @Test
    public void playFlavorEmptyExpectedCertNeverTriggersFalseTamper() {
        // Play Store builds without Play App Signing key configured emit "" instead of the upload key.
        assertFalse(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, "", CERT_A));
        assertFalse(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, "   ", CERT_B));
        assertFalse(InsiderviewNativePlugin.isReleaseSigningCertMismatch(true, CERT_A, CERT_B));
    }

    @Test
    public void releaseCertPinningDetectsMismatchAndAcceptsExactMatch() {
        assertFalse(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, CERT_A, CERT_A));
        assertFalse(
            InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, CERT_A.toUpperCase(), CERT_A)
        );
        assertTrue(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, CERT_A, CERT_B));
        assertTrue(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, CERT_A, null));
        assertTrue(InsiderviewNativePlugin.isReleaseSigningCertMismatch(false, CERT_A, ""));
    }

    @Test
    public void updateUriAllowlistBlocksUntrustedHop0AndAllowsSignedCdnRedirect() {
        URI validHop0 = InsiderviewNativePlugin.parseTrustedUpdateUri(
            "https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.59/Insiderview-Mobile-0.2.0-beta.59.apk",
            false
        );
        assertNotNull(validHop0);

        // CDN URLs must be rejected on hop 0, permitted on redirect hop (including %2F in SAS query)
        String cdnUrl =
            "https://release-assets.githubusercontent.com/github-production-release-asset/123/456?sig=abc%2Fdef%3D";
        assertNull(InsiderviewNativePlugin.parseTrustedUpdateUri(cdnUrl, false));
        assertNotNull(InsiderviewNativePlugin.parseTrustedUpdateUri(cdnUrl, true));

        // Reject path traversal, encoded slashes in path, non-HTTPS, and foreign hosts
        assertNull(
            InsiderviewNativePlugin.parseTrustedUpdateUri(
                "https://github.com/ibsvishal16/insiderview/releases/download/v1/../evil.apk",
                false
            )
        );
        assertNull(
            InsiderviewNativePlugin.parseTrustedUpdateUri(
                "https://release-assets.githubusercontent.com/evil%2Fpath/app.apk",
                true
            )
        );
        assertNull(
            InsiderviewNativePlugin.parseTrustedUpdateUri(
                "http://github.com/ibsvishal16/insiderview/releases/download/v1/app.apk",
                false
            )
        );
        assertNull(
            InsiderviewNativePlugin.parseTrustedUpdateUri(
                "https://evil.example.com/Insiderview.apk",
                true
            )
        );
    }

    @Test
    public void parseSha256FromSumsTextMatchesExactReleaseFileName() {
        String manifest =
            CERT_A + "  Insiderview-Mobile-0.2.0-beta.59.apk\n" +
            CERT_B + "  Insiderview-Desktop-Setup-0.2.0-beta.59.exe\n";
        assertEquals(
            CERT_A,
            InsiderviewNativePlugin.parseSha256FromSumsText(manifest, "Insiderview-Mobile-0.2.0-beta.59.apk")
        );
        assertNull(
            InsiderviewNativePlugin.parseSha256FromSumsText(manifest, "NonExistent.apk")
        );
    }

    @Test
    public void externalBrowserGuardAllowsHttpsOnly() {
        assertTrue(InsiderviewNativePlugin.isSafeExternalBrowserUrl("https://web.dhan.co/login"));
        assertFalse(InsiderviewNativePlugin.isSafeExternalBrowserUrl("http://web.dhan.co/login"));
        assertFalse(InsiderviewNativePlugin.isSafeExternalBrowserUrl("javascript:alert(1)"));
        assertFalse(InsiderviewNativePlugin.isSafeExternalBrowserUrl("https://user:pass@evil.com/path"));
        assertFalse(InsiderviewNativePlugin.isSafeExternalBrowserUrl("https://evil.com/a\nb"));
        assertFalse(InsiderviewNativePlugin.isSafeExternalBrowserUrl(""));
    }

    @Test
    public void pngHeaderValidationAcceptsOnlyValidPngMagicBytes() {
        byte[] validPng = new byte[] {
            (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00
        };
        byte[] fakeJpeg = new byte[] {
            (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0x00, 0x10, 0x4A, 0x46
        };
        assertTrue(InsiderviewNativePlugin.hasValidPngHeader(validPng));
        assertFalse(InsiderviewNativePlugin.hasValidPngHeader(fakeJpeg));
        assertFalse(InsiderviewNativePlugin.hasValidPngHeader(new byte[] { 1, 2, 3 }));
        assertFalse(InsiderviewNativePlugin.hasValidPngHeader(null));
    }
}
