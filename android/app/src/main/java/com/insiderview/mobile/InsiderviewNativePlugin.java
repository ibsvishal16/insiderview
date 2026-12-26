package com.insiderview.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Debug;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.Display;
import android.view.WindowManager;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.play.core.integrity.IntegrityManager;
import com.google.android.play.core.integrity.IntegrityManagerFactory;
import com.google.android.play.core.integrity.IntegrityServiceException;
import com.google.android.play.core.integrity.IntegrityTokenRequest;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FileReader;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(
    name = "InsiderviewNative",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class InsiderviewNativePlugin extends Plugin {

    private static final String ALERT_CHANNEL_ID = "insiderview_price_alerts";
    private static final String ALERT_CHANNEL_NAME = "Price & Indicator Alerts";
    private static final String ALERT_CHANNEL_DESC = "Real-time Insiderview price, trendline, and indicator alert notifications.";
    private static final String UPDATE_CACHE_SUBDIR = "updates";
    private static final String SHARED_CHARTS_CACHE_SUBDIR = "shared_charts";
    private static final int MAX_SHARED_CHART_BYTES = 12 * 1024 * 1024; // 12 MB safety cap for PNG snapshot
    private static final int MAX_SHARED_CHART_BASE64_CHARS = ((MAX_SHARED_CHART_BYTES + 2) / 3) * 4 + 1024;
    private static final long MIN_VALID_APK_BYTES = 512L * 1024L; // 512 KB sanity floor
    private static final long MAX_VALID_APK_BYTES = 150L * 1024L * 1024L; // 150 MB upper bound against cache exhaustion
    private static final int MAX_SHA256SUMS_BYTES = 64 * 1024; // 64 KB max checksum manifest size
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String VAULT_KEY_ALIAS = "insiderview_secure_vault_v1";
    private static final String VAULT_PREFS_NAME = "insiderview_keystore_vault_v1";
    private static final String VAULT_CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int VAULT_GCM_TAG_BITS = 128;
    private static final Object VAULT_LOCK = new Object();

    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService mediaExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService integrityExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean isDownloadingUpdate = new AtomicBoolean(false);
    private final AtomicBoolean isBiometricPromptActive = new AtomicBoolean(false);
    private volatile String cachedSigningCertSha256 = null;
    private volatile Boolean cachedEmulatorFlag = null;
    private volatile File activeHandedOffApkFile = null;

    @Override
    public void load() {
        super.load();
        // Register the alert notification channel eagerly so Android 8+ background FCM pushes
        // targeting insiderview_price_alerts work even before the user visits in-app settings.
        try {
            Context ctx = getContext();
            if (ctx != null) {
                ensureAlertNotificationChannel(ctx);
            }
        } catch (Exception ignored) {
            // Never block native plugin startup if notification channel setup fails on older ROMs
        }
        // Clean up old cached update APKs silently on startup (keeps phone storage clean)
        updateExecutor.execute(this::pruneStaleUpdateCache);
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        isBiometricPromptActive.set(false);
        try {
            updateExecutor.shutdownNow();
        } catch (Exception ignored) {
            // ignore
        }
        try {
            mediaExecutor.shutdownNow();
        } catch (Exception ignored) {
            // ignore
        }
        try {
            integrityExecutor.shutdownNow();
        } catch (Exception ignored) {
            // ignore
        }
    }

    private void pruneStaleUpdateCache() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            PackageManager pm = ctx.getPackageManager();
            String installedVersion = "";
            long installedVersionCode = 0L;
            try {
                PackageInfo pkg = pm.getPackageInfo(ctx.getPackageName(), 0);
                if (pkg != null) {
                    if (pkg.versionName != null) {
                        installedVersion = pkg.versionName.replaceAll("[^A-Za-z0-9._-]", "_");
                    }
                    installedVersionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                        ? pkg.getLongVersionCode()
                        : pkg.versionCode;
                }
            } catch (Exception ignored) {
                // ignore
            }
            File dir = new File(ctx.getCacheDir(), UPDATE_CACHE_SUBDIR);
            if (!dir.exists() || !dir.isDirectory()) return;
            File[] files = dir.listFiles();
            if (files == null) return;
            long now = System.currentTimeMillis();
            for (File f : files) {
                if (!f.isFile()) continue;
                String name = f.getName();
                boolean isAlreadyInstalled =
                    !installedVersion.isEmpty() &&
                    name.equals("insiderview-update-" + installedVersion + ".apk");
                boolean isOlderOrCorruptApk = false;
                if (name.endsWith(".apk") && installedVersionCode > 0L) {
                    try {
                        PackageInfo archiveInfo = pm.getPackageArchiveInfo(f.getAbsolutePath(), 0);
                        if (archiveInfo == null) {
                            isOlderOrCorruptApk = true;
                        } else {
                            long archiveCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                                ? archiveInfo.getLongVersionCode()
                                : archiveInfo.versionCode;
                            if (archiveCode <= installedVersionCode) {
                                isOlderOrCorruptApk = true;
                            }
                        }
                    } catch (Exception ignored) {
                        isOlderOrCorruptApk = true;
                    }
                }
                boolean isStale = name.endsWith(".part") || (now - f.lastModified() > 60L * 60L * 1000L);
                if (isAlreadyInstalled || isOlderOrCorruptApk || isStale) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Exception ignored) {
            // Best-effort cache cleanup
        }
    }

    private void ensureAlertNotificationChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            NotificationChannel existing = manager.getNotificationChannel(ALERT_CHANNEL_ID);
            if (existing == null) {
                NotificationChannel channel = new NotificationChannel(
                    ALERT_CHANNEL_ID,
                    ALERT_CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription(ALERT_CHANNEL_DESC);
                channel.enableVibration(true);
                channel.setShowBadge(true);
                manager.createNotificationChannel(channel);
            }
        }
    }

    private boolean hasNotificationPermission(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                return false;
            }
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled();
    }

    private static final String EXPECTED_PACKAGE_NAME = "com.insiderview.mobile";
    private static final String[] ROOT_BINARY_PATHS = new String[] {
        "/system/bin/su",
        "/system/xbin/su",
        "/sbin/su",
        "/system/sd/xbin/su",
        "/system/bin/failsafe/su",
        "/data/local/su",
        "/data/local/bin/su",
        "/data/local/xbin/su",
        "/su/bin/su",
        "/system/app/Superuser.apk",
        "/sbin/.magisk",
        "/data/adb/magisk",
    };
    private static final String[] ROOT_MANAGEMENT_PACKAGES = new String[] {
        "com.topjohnwu.magisk",
        "io.github.vvb2060.magisk",
        "eu.chainfire.supersu",
        "com.noshufou.android.su",
        "com.koushikdutta.superuser",
        "de.robv.android.xposed.installer",
        "org.lsposed.manager",
        "me.weishu.kernelsu",
    };
    private static final String[] HOOK_MAP_SIGNATURES = new String[] {
        "frida-agent",
        "frida-gadget",
        "libfrida",
        "re.frida.server",
        "xposedbridge",
        "libxposed",
        "lsposed",
        "liblspd",
        "libsubstrate.so",
        "substrateloader",
        "cycript",
    };
    private static final Pattern GITHUB_RELEASE_ASSET_PATH_PATTERN = Pattern.compile(
        "^/ibsvishal16/insiderview/releases/download/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\\.(?:apk|txt|sha256)$",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern SHA256_SUM_LINE_PATTERN = Pattern.compile(
        "^([a-fA-F0-9]{64})\\s+\\*?(.+)$"
    );

    /**
     * Hop-aware, strict java.net.URI allowlist for APK & checksum downloads.
     * - Rejects backslashes, dot-segments (`..`/`.`), encoded `%2e`/`%2f`/`%5c` in origin/path,
     *   control chars, fragments, embedded userinfo, and non-443 ports.
     * - Signed GitHub CDN redirect query parameters (e.g. `sig=...%2F...`,
     *   `response-content-type=application%2Fvnd.android.package-archive`) are permitted on the query string.
     * - Hop 0 (initial URL) ONLY allows official `github.com/ibsvishal16/insiderview/releases/download/...`
     *   or the pinned Insiderview Worker host (blocking arbitrary public GitHub CDN links on hop 0!).
     * - Redirect hops (`isRedirectHop = true`) additionally permit exact GitHub release CDN hosts
     *   (`objects.githubusercontent.com`, `release-assets.githubusercontent.com`, `github-releases.githubusercontent.com`).
     */
    static boolean hasValidPngHeader(byte[] data) {
        if (data == null || data.length < 8) return false;
        return (
            (data[0] & 0xFF) == 0x89 &&
            data[1] == 0x50 &&
            data[2] == 0x4E &&
            data[3] == 0x47 &&
            data[4] == 0x0D &&
            data[5] == 0x0A &&
            data[6] == 0x1A &&
            data[7] == 0x0A
        );
    }

    static boolean isSafeExternalBrowserUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.length() > 4096) return false;
        String trimmed = rawUrl.trim();
        if (!trimmed.startsWith("https://")) return false;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c <= 0x1F || c == 0x7F) return false;
        }
        try {
            URI uri = new URI(trimmed);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            return (
                scheme != null &&
                scheme.equalsIgnoreCase("https") &&
                host != null &&
                !host.isEmpty() &&
                uri.getRawUserInfo() == null
            );
        } catch (Exception ignored) {
            return false;
        }
    }

    static boolean isReleaseSigningCertMismatch(
        boolean isDebugBuild,
        String expectedReleaseCertRaw,
        String installedSigningCertRaw
    ) {
        if (isDebugBuild) return false;
        String expected = expectedReleaseCertRaw != null
            ? expectedReleaseCertRaw.trim().toLowerCase(Locale.US)
            : "";
        if (!expected.matches("^[a-f0-9]{64}$")) {
            return false;
        }
        String installed = installedSigningCertRaw != null
            ? installedSigningCertRaw.trim().toLowerCase(Locale.US)
            : "";
        if (!installed.matches("^[a-f0-9]{64}$")) {
            return true;
        }
        return !MessageDigest.isEqual(
            expected.getBytes(StandardCharsets.US_ASCII),
            installed.getBytes(StandardCharsets.US_ASCII)
        );
    }

    static URI parseTrustedUpdateUri(String rawUrl, boolean isRedirectHop) {
        if (rawUrl == null || rawUrl.length() > 4096 || !rawUrl.startsWith("https://")) return null;
        if (rawUrl.indexOf('#') >= 0) return null;
        for (int i = 0; i < rawUrl.length(); i++) {
            char c = rawUrl.charAt(i);
            if (c <= 0x1F || c == 0x7F) return null;
        }
        int qIdx = rawUrl.indexOf('?');
        String rawOriginAndPath = qIdx >= 0 ? rawUrl.substring(0, qIdx) : rawUrl;
        String lowerOriginAndPath = rawOriginAndPath.toLowerCase(Locale.US);
        if (
            rawOriginAndPath.indexOf('\\') >= 0 ||
            lowerOriginAndPath.contains("%2e") ||
            lowerOriginAndPath.contains("%2f") ||
            lowerOriginAndPath.contains("%5c")
        ) {
            return null;
        }
        try {
            URI uri = new URI(rawUrl);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            String rawAuthority = uri.getRawAuthority();
            String rawPath = uri.getRawPath();
            if (scheme == null || !scheme.equalsIgnoreCase("https") || host == null || rawAuthority == null) {
                return null;
            }
            if (uri.getRawUserInfo() != null || uri.getRawFragment() != null) return null;
            int port = uri.getPort();
            if (port != -1 && port != 443) return null;
            String lowerHost = host.toLowerCase(Locale.US);
            String expectedAuth = port == 443 ? (lowerHost + ":443") : lowerHost;
            if (!rawAuthority.toLowerCase(Locale.US).equals(expectedAuth)) {
                return null;
            }
            if (rawPath == null || rawPath.isEmpty()) return null;
            String lowerPath = rawPath.toLowerCase(Locale.US);
            if (
                rawPath.indexOf('\\') >= 0 ||
                lowerPath.contains("%2e") ||
                lowerPath.contains("%2f") ||
                lowerPath.contains("%5c")
            ) {
                return null;
            }
            // Reject any path containing `.` or `..` segments before or after normalization
            String[] segments = rawPath.split("/");
            for (String seg : segments) {
                if (".".equals(seg) || "..".equals(seg)) return null;
            }
            if (lowerHost.equals("github.com") || lowerHost.equals("www.github.com")) {
                if (!GITHUB_RELEASE_ASSET_PATH_PATTERN.matcher(rawPath).matches()) {
                    return null;
                }
                return uri;
            }
            if (lowerHost.equals("insiderview-cloud-sync.insiderview-app.workers.dev")) {
                return uri;
            }
            if (
                isRedirectHop &&
                (lowerHost.equals("objects.githubusercontent.com") ||
                    lowerHost.equals("release-assets.githubusercontent.com") ||
                    lowerHost.equals("github-releases.githubusercontent.com"))
            ) {
                return uri;
            }
            return null;
        } catch (Exception e) {
            return null;
        }
    }

    private boolean isTrustedUpdateUrl(String rawUrl) {
        return parseTrustedUpdateUri(rawUrl, false) != null;
    }

    static String parseSha256FromSumsText(String sumsText, String targetFileName) {
        if (sumsText == null) return null;
        String cleanTarget = targetFileName != null ? targetFileName.trim().toLowerCase(Locale.US) : "";
        int slashIdx = Math.max(cleanTarget.lastIndexOf('/'), cleanTarget.lastIndexOf('\\'));
        if (slashIdx >= 0) {
            cleanTarget = cleanTarget.substring(slashIdx + 1);
        }
        String[] lines = sumsText.split("\\r?\\n");
        String singleApkHash = null;
        int apkCount = 0;
        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            Matcher m = SHA256_SUM_LINE_PATTERN.matcher(line);
            if (!m.matches()) continue;
            String hash = m.group(1).toLowerCase(Locale.US);
            String rawName = m.group(2).trim();
            int nameSlash = Math.max(rawName.lastIndexOf('/'), rawName.lastIndexOf('\\'));
            String baseName = (nameSlash >= 0 ? rawName.substring(nameSlash + 1) : rawName).toLowerCase(Locale.US);
            if (!cleanTarget.isEmpty() && (baseName.equals(cleanTarget) || rawName.toLowerCase(Locale.US).equals(cleanTarget))) {
                return hash;
            }
            if (baseName.endsWith(".apk") && !baseName.contains("debug") && !baseName.contains("unsigned")) {
                singleApkHash = hash;
                apkCount++;
            }
        }
        // Only fall back to sole release APK line when targetFileName was omitted
        if (cleanTarget.isEmpty() && apkCount == 1) {
            return singleApkHash;
        }
        return null;
    }

    /**
     * Fetches a trusted SHA256SUMS.txt manifest natively (bypassing Android WebView CORS)
     * with strict hop-aware redirect validation, 64 KB size cap, and 6s timeout.
     */
    private String fetchExpectedSha256Natively(String sha256Url, String apkFileName) {
        URI initialUri = parseTrustedUpdateUri(sha256Url, false);
        if (initialUri == null) return null;
        HttpURLConnection conn = null;
        try {
            URI currentUri = initialUri;
            int statusCode = -1;
            for (int hop = 0; hop < 4; hop++) {
                conn = (HttpURLConnection) new URL(currentUri.toASCIIString()).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setRequestProperty("User-Agent", "Insiderview-Mobile-Updater");
                int code = conn.getResponseCode();
                if (
                    code == HttpURLConnection.HTTP_MOVED_PERM ||
                    code == HttpURLConnection.HTTP_MOVED_TEMP ||
                    code == HttpURLConnection.HTTP_SEE_OTHER ||
                    code == 307 ||
                    code == 308
                ) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (location == null || location.isEmpty()) return null;
                    URL resolved = new URL(new URL(currentUri.toASCIIString()), location);
                    URI nextUri = parseTrustedUpdateUri(resolved.toString(), true);
                    if (nextUri == null) return null;
                    currentUri = nextUri;
                    continue;
                }
                statusCode = code;
                break;
            }
            if (conn == null || statusCode < 200 || statusCode >= 300) return null;
            long cl = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                ? conn.getContentLengthLong()
                : conn.getContentLength();
            if (cl > MAX_SHA256SUMS_BYTES) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[4096];
                int read;
                int total = 0;
                while ((read = in.read(buf)) != -1) {
                    total += read;
                    if (total > MAX_SHA256SUMS_BYTES) return null;
                    baos.write(buf, 0, read);
                }
            }
            String text = new String(baos.toByteArray(), StandardCharsets.UTF_8);
            return parseSha256FromSumsText(text, apkFileName);
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private String computeSha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return bytesToHex(md.digest(data));
        } catch (Exception e) {
            return null;
        }
    }

    private String computeFileSha256Hex(File file) {
        if (file == null || !file.exists() || !file.isFile()) return null;
        try (FileInputStream fis = new FileInputStream(file)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[16384];
            int read;
            while ((read = fis.read(buf)) != -1) {
                md.update(buf, 0, read);
            }
            return bytesToHex(md.digest());
        } catch (Exception e) {
            return null;
        }
    }

    private static final class PackageSignerProfile {
        final boolean hasMultipleSigners;
        final Set<String> currentSigners;
        final String activeSingleSigner;
        final Set<String> historySigners;

        PackageSignerProfile(
            boolean hasMultipleSigners,
            Set<String> currentSigners,
            String activeSingleSigner,
            Set<String> historySigners
        ) {
            this.hasMultipleSigners = hasMultipleSigners;
            this.currentSigners = currentSigners;
            this.activeSingleSigner = activeSingleSigner;
            this.historySigners = historySigners;
        }
    }

    private PackageSignerProfile extractSignerProfile(PackageInfo pkgInfo) {
        Set<String> current = new HashSet<>();
        Set<String> history = new HashSet<>();
        String activeSingle = null;
        boolean multiple = false;
        if (pkgInfo == null) {
            return new PackageSignerProfile(false, current, null, history);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pkgInfo.signingInfo != null) {
            SigningInfo info = pkgInfo.signingInfo;
            multiple = info.hasMultipleSigners();
            Signature[] apkSigners = info.getApkContentsSigners();
            if (apkSigners != null) {
                for (Signature sig : apkSigners) {
                    if (sig != null) {
                        String hex = computeSha256Hex(sig.toByteArray());
                        if (hex != null) {
                            current.add(hex);
                            if (activeSingle == null) activeSingle = hex;
                        }
                    }
                }
            }
            if (!multiple) {
                Signature[] hist = info.getSigningCertificateHistory();
                if (hist != null) {
                    for (Signature sig : hist) {
                        if (sig != null) {
                            String hex = computeSha256Hex(sig.toByteArray());
                            if (hex != null) {
                                history.add(hex);
                            }
                        }
                    }
                    // Last entry of signingCertificateHistory is the active current signer per Android docs
                    if (activeSingle == null && hist.length > 0 && hist[hist.length - 1] != null) {
                        activeSingle = computeSha256Hex(hist[hist.length - 1].toByteArray());
                        if (activeSingle != null) current.add(activeSingle);
                    }
                }
            }
        }

        if (current.isEmpty()) {
            @SuppressWarnings("deprecation")
            Signature[] legacySigs = pkgInfo.signatures;
            if (legacySigs != null) {
                multiple = legacySigs.length > 1;
                for (Signature sig : legacySigs) {
                    if (sig != null) {
                        String hex = computeSha256Hex(sig.toByteArray());
                        if (hex != null) {
                            current.add(hex);
                            history.add(hex);
                            if (activeSingle == null) activeSingle = hex;
                        }
                    }
                }
            }
        }
        return new PackageSignerProfile(multiple, current, activeSingle, history);
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getInstalledPackageInfoWithSigners(PackageManager pm, String packageName) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            long flags = (long) PackageManager.GET_SIGNING_CERTIFICATES | (long) PackageManager.GET_SIGNATURES;
            return pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags));
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return pm.getPackageInfo(
                packageName,
                PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES
            );
        }
        return pm.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
    }

    /**
     * Workaround for AOSP Issue #159537841 / #243324820 on Android 9-14:
     * `getPackageArchiveInfo` MUST pass BOTH `GET_SIGNING_CERTIFICATES | GET_SIGNATURES`
     * (with single-flag fallback) so `signingInfo` is reliably populated for uninstalled APKs.
     */
    @SuppressWarnings("deprecation")
    private PackageInfo getArchivePackageInfoWithSigners(PackageManager pm, File apkFile) {
        String path = apkFile.getAbsolutePath();
        PackageInfo info;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            long flags = (long) PackageManager.GET_SIGNING_CERTIFICATES | (long) PackageManager.GET_SIGNATURES;
            info = pm.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(flags));
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info = pm.getPackageArchiveInfo(
                path,
                PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES
            );
        } else {
            info = pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES);
        }
        boolean missingSigners =
            info == null ||
            ((Build.VERSION.SDK_INT < Build.VERSION_CODES.P || info.signingInfo == null) &&
                (info.signatures == null || info.signatures.length == 0));
        if (missingSigners) {
            PackageInfo fallback = pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES);
            if (fallback != null) {
                return fallback;
            }
        }
        return info;
    }

    private String getPrimaryInstalledSigningCertSha256(Context ctx) {
        if (cachedSigningCertSha256 != null) return cachedSigningCertSha256;
        if (ctx == null) return null;
        try {
            PackageInfo installed = getInstalledPackageInfoWithSigners(ctx.getPackageManager(), ctx.getPackageName());
            PackageSignerProfile profile = extractSignerProfile(installed);
            if (profile.activeSingleSigner != null) {
                cachedSigningCertSha256 = profile.activeSingleSigner;
                return cachedSigningCertSha256;
            }
        } catch (Exception ignored) {
            // ignore
        }
        return null;
    }

    /**
     * Tier 2 APK Security Gate: validates ZIP magic, bounded size, exact package name,
     * anti-downgrade version code, strict signing certificate SHA-256 pinning (supporting
     * exact multi-signer set equality and forward-only v3 rotation lineage), and SHA-256 file checksum.
     * Returns null when valid, or a clear security error string when rejected.
     */
    private String verifyUpdateApkSecurity(Context ctx, File file, String expectedSha256Raw) {
        if (file == null || !file.exists() || file.length() < MIN_VALID_APK_BYTES || file.length() > MAX_VALID_APK_BYTES) {
            return "Downloaded update file failed APK size verification.";
        }
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] magic = new byte[4];
            if (fis.read(magic) != 4) return "Downloaded update file is unreadable.";
            if (magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04) {
                return "Downloaded update file is not a valid APK archive.";
            }
        } catch (Exception e) {
            return "Failed reading downloaded APK archive.";
        }

        String cleanExpectedSha = expectedSha256Raw != null ? expectedSha256Raw.trim().toLowerCase(Locale.US) : "";
        if (!cleanExpectedSha.isEmpty()) {
            if (!cleanExpectedSha.matches("^[a-f0-9]{64}$")) {
                return "Invalid expected APK SHA-256 digest format.";
            }
            String actualSha = computeFileSha256Hex(file);
            if (actualSha == null || !MessageDigest.isEqual(
                actualSha.getBytes(StandardCharsets.US_ASCII),
                cleanExpectedSha.getBytes(StandardCharsets.US_ASCII)
            )) {
                return "APK SHA-256 checksum mismatch — download may be corrupted or tampered.";
            }
        }

        if (ctx == null) {
            return "Android context unavailable for APK verification.";
        }

        try {
            PackageManager pm = ctx.getPackageManager();
            PackageInfo installedInfo = getInstalledPackageInfoWithSigners(pm, ctx.getPackageName());
            if (installedInfo == null) {
                return "Unable to inspect installed application signature.";
            }
            PackageInfo archiveInfo = getArchivePackageInfoWithSigners(pm, file);
            if (archiveInfo == null || archiveInfo.packageName == null) {
                return "Downloaded APK manifest could not be parsed.";
            }
            if (!ctx.getPackageName().equals(archiveInfo.packageName)) {
                return "APK package ID mismatch — update blocked for security.";
            }

            long installedVersionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? installedInfo.getLongVersionCode()
                : installedInfo.versionCode;
            long archiveVersionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? archiveInfo.getLongVersionCode()
                : archiveInfo.versionCode;
            if (installedVersionCode > 0L && archiveVersionCode <= installedVersionCode) {
                return "APK downgrade or same-version reinstall blocked — update must be newer than installed build.";
            }

            // Tier 2: Hard signing certificate pinning
            PackageSignerProfile installedProfile = extractSignerProfile(installedInfo);
            PackageSignerProfile archiveProfile = extractSignerProfile(archiveInfo);
            if (installedProfile.currentSigners.isEmpty() || archiveProfile.currentSigners.isEmpty()) {
                return "Unable to verify APK signing certificate — update blocked.";
            }

            boolean signerMatches;
            if (installedProfile.hasMultipleSigners || archiveProfile.hasMultipleSigners) {
                // Multi-signer APKs require exact set equality across all active APK signers
                signerMatches = installedProfile.currentSigners.equals(archiveProfile.currentSigners);
            } else {
                // Single-signer APK: exact active key match OR forward Android v3 rotation lineage
                // (installed active key present in archive's signingCertificateHistory — never vice versa!)
                String instActive = installedProfile.activeSingleSigner;
                String archActive = archiveProfile.activeSingleSigner;
                signerMatches =
                    instActive != null &&
                    archActive != null &&
                    (instActive.equals(archActive) || archiveProfile.historySigners.contains(instActive));
            }
            if (!signerMatches) {
                return "APK signing certificate mismatch — untrusted update blocked for security.";
            }
        } catch (Exception e) {
            return "APK signing certificate verification failed.";
        }
        return null;
    }

    private File getUpdateApkFile(Context ctx, String version) {
        File dir = new File(ctx.getCacheDir(), UPDATE_CACHE_SUBDIR);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        String safeVer = (version != null ? version : "latest").replaceAll("[^A-Za-z0-9._-]", "_");
        if (safeVer.length() > 48) {
            safeVer = safeVer.substring(0, 48);
        }
        return new File(dir, "insiderview-update-" + safeVer + ".apk");
    }

    private boolean isValidApkArchive(Context ctx, File file) {
        return verifyUpdateApkSecurity(ctx, file, null) == null;
    }

    private void emitUpdateProgress(String stage, int progress, long downloadedBytes, long totalBytes, String errorMsg) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        data.put("progress", Math.max(0, Math.min(100, progress)));
        data.put("downloadedBytes", downloadedBytes);
        data.put("totalBytes", totalBytes);
        if (errorMsg != null) {
            data.put("error", errorMsg);
        }
        notifyListeners("updateDownloadProgress", data, false);
    }

    private boolean canRequestPackageInstallsSafe(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                return ctx.getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                return false;
            }
        }
        return true;
    }

    private void launchPackageInstallerAndResolve(
        Context ctx,
        File apkFile,
        PluginCall call,
        long finalSize,
        Runnable onComplete
    ) {
        Uri apkUri = FileProvider.getUriForFile(
            ctx,
            ctx.getPackageName() + ".updateprovider",
            apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            if (onComplete != null) onComplete.run();
            String msg = "App is in background — reopen Insiderview to launch the update installer.";
            emitUpdateProgress("error", 0, 0, 0, msg);
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", msg);
            call.resolve(ret);
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                if (activity.isFinishing() || activity.isDestroyed()) {
                    String msg = "App is closing — reopen Insiderview to install update.";
                    emitUpdateProgress("error", 0, 0, 0, msg);
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("stage", "error");
                    ret.put("error", msg);
                    call.resolve(ret);
                    return;
                }
                activeHandedOffApkFile = apkFile;
                activity.startActivity(intent);
                emitUpdateProgress("installing", 100, finalSize, finalSize, null);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("stage", "installing");
                ret.put("downloadedBytes", finalSize);
                call.resolve(ret);
            } catch (Exception ex) {
                String msg = "Unable to open Android Package Installer: " + ex.getMessage();
                emitUpdateProgress("error", 0, 0, 0, msg);
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("stage", "error");
                ret.put("error", msg);
                call.resolve(ret);
            } finally {
                if (onComplete != null) onComplete.run();
            }
        });
    }

    @PluginMethod
    public void canInstallUpdates(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", canRequestPackageInstallsSafe(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
                return;
            } catch (Exception e) {
                call.reject("Unable to open install permission settings: " + e.getMessage());
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void installCachedUpdate(PluginCall call) {
        if (!BuildConfig.ALLOW_SELF_UPDATE) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Updates for Google Play builds are managed through Google Play Store.");
            call.resolve(ret);
            return;
        }
        final Context rawCtx = getContext();
        if (rawCtx == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Android context unavailable.");
            call.resolve(ret);
            return;
        }
        final Context ctx = rawCtx.getApplicationContext();
        final String version = call.getString("version", "latest");
        final String expectedSha256 = call.getString("expectedSha256", null);
        final String sha256Url = call.getString("sha256Url", null);
        final String apkFileName = call.getString("apkFileName", null);
        if (!isDownloadingUpdate.compareAndSet(false, true)) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "downloading");
            ret.put("error", "An update operation is already in progress.");
            call.resolve(ret);
            return;
        }
        try {
            updateExecutor.execute(() -> {
                boolean handedOffToUi = false;
                try {
                    File apkFile = getUpdateApkFile(ctx, version);
                    if (!apkFile.exists()) {
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("stage", "not_cached");
                        ret.put("error", "Cached update APK not found. Tap Update Now to download.");
                        call.resolve(ret);
                        return;
                    }
                    String effectiveSha256 = expectedSha256;
                    if ((effectiveSha256 == null || effectiveSha256.trim().isEmpty()) && sha256Url != null && !sha256Url.trim().isEmpty()) {
                        effectiveSha256 = fetchExpectedSha256Natively(sha256Url, apkFileName);
                        if (effectiveSha256 == null || effectiveSha256.trim().isEmpty()) {
                            String shaErr = "Unable to verify APK SHA-256 checksum manifest — update blocked for security.";
                            emitUpdateProgress("error", 0, 0, 0, shaErr);
                            JSObject ret = new JSObject();
                            ret.put("ok", false);
                            ret.put("stage", "error");
                            ret.put("error", shaErr);
                            call.resolve(ret);
                            return;
                        }
                    }
                    String verifyErr = verifyUpdateApkSecurity(ctx, apkFile, effectiveSha256);
                    if (verifyErr != null) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                        emitUpdateProgress("error", 0, 0, 0, verifyErr);
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("stage", "error");
                        ret.put("error", verifyErr);
                        call.resolve(ret);
                        return;
                    }
                    if (!canRequestPackageInstallsSafe(ctx)) {
                        emitUpdateProgress("permission_required", 100, apkFile.length(), apkFile.length(), null);
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("stage", "permission_required");
                        call.resolve(ret);
                        return;
                    }
                    handedOffToUi = true;
                    launchPackageInstallerAndResolve(ctx, apkFile, call, apkFile.length(), () -> isDownloadingUpdate.set(false));
                } catch (Exception e) {
                    emitUpdateProgress("error", 0, 0, 0, e.getMessage());
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("stage", "error");
                    ret.put("error", "Failed to launch installer: " + e.getMessage());
                    call.resolve(ret);
                } finally {
                    if (!handedOffToUi) {
                        isDownloadingUpdate.set(false);
                    }
                }
            });
        } catch (Exception ex) {
            isDownloadingUpdate.set(false);
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Updater worker unavailable: " + ex.getMessage());
            call.resolve(ret);
        }
    }

    /**
     * Downloads the signed APK directly into app-private cache (never exposed in File Manager / Downloads),
     * streams live 0-100% progress to JS, validates the APK signing cert + SHA-256, and launches Android PackageInstaller.
     */
    @PluginMethod
    public void downloadAndInstallUpdate(PluginCall call) {
        if (!BuildConfig.ALLOW_SELF_UPDATE) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Updates for Google Play builds are managed through Google Play Store.");
            call.resolve(ret);
            return;
        }
        final String urlStr = call.getString("url", "");
        final String version = call.getString("version", "latest");
        final String expectedSha256 = call.getString("expectedSha256", null);
        final String sha256Url = call.getString("sha256Url", null);
        final String apkFileName = call.getString("apkFileName", null);
        final URI initialUri = parseTrustedUpdateUri(urlStr, false);
        if (initialUri == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Untrusted or invalid APK update URL.");
            call.resolve(ret);
            return;
        }
        final Context rawCtx = getContext();
        if (rawCtx == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Android context unavailable.");
            call.resolve(ret);
            return;
        }
        if (!isDownloadingUpdate.compareAndSet(false, true)) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "downloading");
            ret.put("error", "An update download is already in progress.");
            call.resolve(ret);
            return;
        }

        final Context ctx = rawCtx.getApplicationContext();
        try {
            updateExecutor.execute(() -> {
            File targetFile = getUpdateApkFile(ctx, version);
            File partFile = new File(targetFile.getAbsolutePath() + ".part");
            boolean handedOffToUi = false;
            try {
                // Resolve expected SHA-256 natively if WebView CORS prevented JS resolution — fail closed if manifest fetch fails!
                String effectiveSha256 = expectedSha256;
                if ((effectiveSha256 == null || effectiveSha256.trim().isEmpty()) && sha256Url != null && !sha256Url.trim().isEmpty()) {
                    effectiveSha256 = fetchExpectedSha256Natively(sha256Url, apkFileName);
                    if (effectiveSha256 == null || effectiveSha256.trim().isEmpty()) {
                        throw new Exception("Unable to verify APK SHA-256 checksum manifest — update blocked for security.");
                    }
                }

                // Fast-path: if already cached and passes signing cert + SHA-256 verification, skip re-downloading!
                if (verifyUpdateApkSecurity(ctx, targetFile, effectiveSha256) != null) {
                    if (targetFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        targetFile.delete();
                    }
                    // Remove older cached APKs before downloading new version (preserve active handed-off APK)
                    File cacheDir = targetFile.getParentFile();
                    File keepHandedOff = activeHandedOffApkFile;
                    if (cacheDir != null && cacheDir.exists()) {
                        File[] oldFiles = cacheDir.listFiles();
                        if (oldFiles != null) {
                            for (File old : oldFiles) {
                                if (old.isFile() && !old.equals(targetFile) && !old.equals(keepHandedOff)) {
                                    //noinspection ResultOfMethodCallIgnored
                                    old.delete();
                                }
                            }
                        }
                    }

                    emitUpdateProgress("downloading", 0, 0, 0, null);

                    // Follow up to 6 HTTPS redirects cleanly with hop-aware validation & leak-proof disconnect
                    URI currentUri = initialUri;
                    HttpURLConnection conn = null;
                    int statusCode = -1;
                    try {
                        for (int hop = 0; hop < 6; hop++) {
                            URL u = new URL(currentUri.toASCIIString());
                            conn = (HttpURLConnection) u.openConnection();
                            conn.setInstanceFollowRedirects(false);
                            conn.setConnectTimeout(15000);
                            conn.setReadTimeout(30000);
                            conn.setRequestProperty("User-Agent", "Insiderview-Mobile-Updater");
                            int code = conn.getResponseCode();
                            if (
                                code == HttpURLConnection.HTTP_MOVED_PERM ||
                                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                                code == HttpURLConnection.HTTP_SEE_OTHER ||
                                code == 307 ||
                                code == 308
                            ) {
                                String location = conn.getHeaderField("Location");
                                conn.disconnect();
                                conn = null;
                                if (location == null || location.isEmpty()) {
                                    throw new Exception("Empty redirect while downloading APK.");
                                }
                                URL resolved = new URL(u, location);
                                URI nextUri = parseTrustedUpdateUri(resolved.toString(), true);
                                if (nextUri == null) {
                                    throw new Exception("Blocked untrusted update redirect.");
                                }
                                currentUri = nextUri;
                                continue;
                            }
                            statusCode = code;
                            break;
                        }

                        if (conn == null || statusCode < 0) {
                            throw new Exception("Too many redirects while connecting to update server.");
                        }
                        if (statusCode < 200 || statusCode >= 300) {
                            throw new Exception("Update server returned HTTP " + statusCode);
                        }

                        long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                            ? conn.getContentLengthLong()
                            : conn.getContentLength();
                        if (totalBytes > MAX_VALID_APK_BYTES) {
                            throw new Exception("Update APK exceeds maximum allowed size limit.");
                        }
                        long downloadedBytes = 0;
                        long lastEmitMs = 0;

                        try (
                            InputStream in = new BufferedInputStream(conn.getInputStream());
                            FileOutputStream out = new FileOutputStream(partFile)
                        ) {
                            byte[] buf = new byte[16384];
                            int read;
                            while ((read = in.read(buf)) != -1) {
                                if (Thread.currentThread().isInterrupted()) {
                                    throw new InterruptedException("APK update download cancelled.");
                                }
                                downloadedBytes += read;
                                if (downloadedBytes > MAX_VALID_APK_BYTES) {
                                    throw new Exception("Update APK exceeded maximum allowed download size.");
                                }
                                out.write(buf, 0, read);
                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 150) {
                                    int pct = totalBytes > 0
                                        ? (int) Math.min(99L, (downloadedBytes * 100L) / totalBytes)
                                        : 0;
                                    emitUpdateProgress("downloading", pct, downloadedBytes, totalBytes, null);
                                    lastEmitMs = now;
                                }
                            }
                            out.flush();
                        }

                        emitUpdateProgress("verifying", 99, downloadedBytes, Math.max(totalBytes, downloadedBytes), null);
                        if (totalBytes > 0 && downloadedBytes != totalBytes) {
                            //noinspection ResultOfMethodCallIgnored
                            partFile.delete();
                            throw new Exception(
                                "Incomplete APK download (" + downloadedBytes + " / " + totalBytes + " bytes)."
                            );
                        }
                    } finally {
                        if (conn != null) {
                            conn.disconnect();
                        }
                    }

                    String verifyErr = verifyUpdateApkSecurity(ctx, partFile, effectiveSha256);
                    if (verifyErr != null) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        throw new Exception(verifyErr);
                    }
                    if (targetFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        targetFile.delete();
                    }
                    if (!partFile.renameTo(targetFile)) {
                        throw new Exception("Failed to finalize update package in app cache.");
                    }
                }

                long finalSize = targetFile.length();
                if (!canRequestPackageInstallsSafe(ctx)) {
                    emitUpdateProgress("permission_required", 100, finalSize, finalSize, null);
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("stage", "permission_required");
                    ret.put("downloadedBytes", finalSize);
                    call.resolve(ret);
                    return;
                }

                handedOffToUi = true;
                launchPackageInstallerAndResolve(ctx, targetFile, call, finalSize, () -> isDownloadingUpdate.set(false));
            } catch (Exception e) {
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                String msg = e.getMessage() != null ? e.getMessage() : "In-app update failed.";
                emitUpdateProgress("error", 0, 0, 0, msg);
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("stage", "error");
                ret.put("error", msg);
                call.resolve(ret);
            } finally {
                if (!handedOffToUi) {
                    isDownloadingUpdate.set(false);
                }
            }
        });
        } catch (Exception submitEx) {
            isDownloadingUpdate.set(false);
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Updater worker unavailable: " + submitEx.getMessage());
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void openExternalBrowser(PluginCall call) {
        String rawUrl = call.getString("url", "");
        if (!isSafeExternalBrowserUrl(rawUrl)) {
            call.reject("Invalid or non-HTTPS URL");
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Android context unavailable");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl.trim()));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to open external browser: " + e.getMessage());
        }
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        String mode = call.getString("orientation", "unspecified");
        int orientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        if ("landscape".equalsIgnoreCase(mode)) {
            orientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        } else if ("portrait".equalsIgnoreCase(mode)) {
            orientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        }
        final int targetOrientation = orientation;
        final Activity act = getActivity();
        if (act == null || act.isFinishing() || act.isDestroyed()) {
            call.reject("Activity unavailable");
            return;
        }
        act.runOnUiThread(() -> {
            if (act.isFinishing() || act.isDestroyed()) {
                call.reject("Activity unavailable");
                return;
            }
            try {
                act.setRequestedOrientation(targetOrientation);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to change orientation: " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        Context ctx = getContext();
        ensureAlertNotificationChannel(ctx);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            boolean enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
            JSObject ret = new JSObject();
            ret.put("granted", enabled);
            ret.put("status", enabled ? "granted" : "disabled");
            call.resolve(ret);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            boolean enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
            JSObject ret = new JSObject();
            ret.put("granted", enabled);
            ret.put("status", enabled ? "granted" : "disabled");
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        Context ctx = getContext();
        boolean permGranted = getPermissionState("notifications") == PermissionState.GRANTED;
        boolean enabled = permGranted && (ctx == null || NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        JSObject ret = new JSObject();
        ret.put("granted", enabled);
        ret.put("status", enabled ? "granted" : (permGranted ? "disabled" : "denied"));
        call.resolve(ret);
    }

    @PluginMethod
    public void showAlertNotification(PluginCall call) {
        Context ctx = getContext();
        ensureAlertNotificationChannel(ctx);
        if (!hasNotificationPermission(ctx)) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "permission_denied");
            call.resolve(ret);
            return;
        }
        String title = call.getString("title", "Insiderview Alert");
        String body = call.getString("body", "Price alert triggered.");
        String symbol = call.getString("symbol", "");
        Integer rawId = call.getInt("notificationId");
        int notificationId = rawId != null ? rawId : (int) (System.currentTimeMillis() & 0x7fffffff);

        try {
            Intent launchIntent = new Intent(ctx, MainActivity.class);
            launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (symbol != null && !symbol.isEmpty()) {
                launchIntent.putExtra("alert_symbol", symbol);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(ctx, notificationId, launchIntent, flags);

            int iconRes = ctx.getApplicationInfo().icon;
            if (iconRes == 0) {
                iconRes = android.R.drawable.ic_dialog_info;
            }

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, ALERT_CHANNEL_ID)
                .setSmallIcon(iconRes)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);

            NotificationManagerCompat.from(ctx).notify(notificationId, builder.build());

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("id", notificationId);
            call.resolve(ret);
        } catch (SecurityException se) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "security_exception");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to post alert notification: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getRuntimeDiagnostics(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        try {
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pkgInfo = pm.getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? pkgInfo.getLongVersionCode()
                : pkgInfo.versionCode;
            ret.put("versionName", pkgInfo.versionName != null ? pkgInfo.versionName : "unknown");
            ret.put("versionCode", versionCode);
        } catch (Exception e) {
            ret.put("versionName", "unknown");
            ret.put("versionCode", 0);
        }

        ApplicationInfo appInfo = ctx.getApplicationInfo();
        boolean isDebuggable = (appInfo.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        int fcmResId = ctx.getResources().getIdentifier("google_app_id", "string", ctx.getPackageName());

        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "unknown");
        ret.put("model", Build.MODEL != null ? Build.MODEL : "unknown");
        ret.put("isDebuggable", isDebuggable);
        ret.put("notificationsEnabled", hasNotificationPermission(ctx));
        ret.put("hasFirebaseConfig", fcmResId != 0);
        ret.put("canInstallUpdates", BuildConfig.ALLOW_SELF_UPDATE && canRequestPackageInstallsSafe(ctx));
        ret.put("distributionChannel", BuildConfig.DISTRIBUTION_CHANNEL);
        ret.put("allowSelfUpdate", BuildConfig.ALLOW_SELF_UPDATE);
        int currentRefreshHz = 60;
        int maxRefreshHz = 60;
        try {
            Display display = null;
            Activity act = getActivity();
            if (act != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    display = act.getDisplay();
                }
                if (display == null && act.getWindowManager() != null) {
                    @SuppressWarnings("deprecation")
                    Display fallbackDisplay = act.getWindowManager().getDefaultDisplay();
                    display = fallbackDisplay;
                }
            }
            if (display != null) {
                currentRefreshHz = Math.max(30, Math.round(display.getRefreshRate()));
                maxRefreshHz = currentRefreshHz;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Display.Mode curMode = display.getMode();
                    Display.Mode[] modes = display.getSupportedModes();
                    if (curMode != null && modes != null) {
                        for (Display.Mode m : modes) {
                            if (
                                m.getPhysicalWidth() == curMode.getPhysicalWidth() &&
                                m.getPhysicalHeight() == curMode.getPhysicalHeight()
                            ) {
                                int modeHz = Math.round(m.getRefreshRate());
                                if (modeHz > maxRefreshHz) {
                                    maxRefreshHz = modeHz;
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Keep safe 60Hz fallback
        }
        boolean keystoreReady = false;
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
            ks.load(null);
            keystoreReady = true;
        } catch (Exception ignored) {
            keystoreReady = false;
        }
        ret.put("displayRefreshRateHz", currentRefreshHz);
        ret.put("maxSupportedRefreshRateHz", maxRefreshHz);
        ret.put("hardwareKeystoreAvailable", keystoreReady);
        call.resolve(ret);
    }

    // -------------------------------------------------------------------------
    // Hardware-Backed Android Keystore AES-256-GCM Secret Vault (Tier 1 Security)
    // -------------------------------------------------------------------------

    private boolean isValidSecretKey(String key) {
        return key != null && key.matches("^[A-Za-z0-9._-]{1,64}$");
    }

    private void resetVaultKeyAndPrefs(Context ctx) {
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            if (keyStore.containsAlias(VAULT_KEY_ALIAS)) {
                keyStore.deleteEntry(VAULT_KEY_ALIAS);
            }
        } catch (Exception ignored) {
            // Best-effort keystore alias cleanup
        }
        try {
            getVaultPrefs(ctx).edit().clear().commit();
        } catch (Exception ignored) {
            // Best-effort prefs cleanup
        }
    }

    private SecretKey generateFreshVaultSecretKey() throws Exception {
        KeyGenerator keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            VAULT_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private SecretKey getOrCreateVaultSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        if (keyStore.containsAlias(VAULT_KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(VAULT_KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                SecretKey existing = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                if (existing != null) {
                    return existing;
                }
            }
        }
        return generateFreshVaultSecretKey();
    }

    private SharedPreferences getVaultPrefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(VAULT_PREFS_NAME, Context.MODE_PRIVATE);
    }

    private String encryptVaultPayload(String value, SecretKey secretKey) throws Exception {
        Cipher cipher = Cipher.getInstance(VAULT_CIPHER_TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        byte[] iv = cipher.getIV();
        byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return (
            "v1:" +
            Base64.encodeToString(iv, Base64.NO_WRAP) +
            "." +
            Base64.encodeToString(ciphertext, Base64.NO_WRAP)
        );
    }

    @PluginMethod
    public void setSecureSecret(PluginCall call) {
        String key = call.getString("key", "");
        String value = call.getString("value", null);
        if (!isValidSecretKey(key)) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Invalid secret key name.");
            call.resolve(err);
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Android context unavailable.");
            call.resolve(err);
            return;
        }
        synchronized (VAULT_LOCK) {
            try {
                SharedPreferences prefs = getVaultPrefs(ctx);
                if (value == null || value.isEmpty()) {
                    // Synchronous commit() guarantees disk durability before returning to JS
                    boolean removed = prefs.edit().remove(key).commit();
                    JSObject ok = new JSObject();
                    ok.put("ok", removed);
                    ok.put("backedByKeystore", true);
                    call.resolve(ok);
                    return;
                }
                String encoded;
                try {
                    SecretKey secretKey = getOrCreateVaultSecretKey();
                    encoded = encryptVaultPayload(value, secretKey);
                } catch (Exception firstErr) {
                    // Self-heal invalidated/corrupted Keystore alias (e.g. OEM OTA or TEE reset) by regenerating once
                    resetVaultKeyAndPrefs(ctx);
                    SecretKey freshKey = generateFreshVaultSecretKey();
                    encoded = encryptVaultPayload(value, freshKey);
                }
                // Synchronous commit() prevents process-kill refresh-token replay -> all-device revocation!
                boolean saved = prefs.edit().putString(key, encoded).commit();
                JSObject res = new JSObject();
                res.put("ok", saved);
                res.put("backedByKeystore", true);
                if (!saved) {
                    res.put("error", "Secure vault disk commit failed.");
                }
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "Secure vault write failed.");
                call.resolve(err);
            }
        }
    }

    @PluginMethod
    public void getSecureSecret(PluginCall call) {
        String key = call.getString("key", "");
        if (!isValidSecretKey(key)) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("value", JSObject.NULL);
            err.put("error", "Invalid secret key name.");
            call.resolve(err);
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("value", JSObject.NULL);
            err.put("error", "Android context unavailable.");
            call.resolve(err);
            return;
        }
        synchronized (VAULT_LOCK) {
            SharedPreferences prefs = getVaultPrefs(ctx);
            String encoded = prefs.getString(key, null);
            if (encoded == null || encoded.isEmpty()) {
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("value", JSObject.NULL);
                ok.put("backedByKeystore", true);
                call.resolve(ok);
                return;
            }
            try {
                if (!encoded.startsWith("v1:")) {
                    throw new IllegalStateException("Unsupported vault format.");
                }
                String payload = encoded.substring(3);
                int dotIdx = payload.indexOf('.');
                if (dotIdx <= 0 || dotIdx >= payload.length() - 1) {
                    throw new IllegalStateException("Corrupt vault payload.");
                }
                byte[] iv = Base64.decode(payload.substring(0, dotIdx), Base64.NO_WRAP);
                byte[] ciphertext = Base64.decode(payload.substring(dotIdx + 1), Base64.NO_WRAP);
                SecretKey secretKey = getOrCreateVaultSecretKey();
                Cipher cipher = Cipher.getInstance(VAULT_CIPHER_TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(VAULT_GCM_TAG_BITS, iv));
                byte[] plaintext = cipher.doFinal(ciphertext);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("value", new String(plaintext, StandardCharsets.UTF_8));
                ok.put("backedByKeystore", true);
                call.resolve(ok);
            } catch (Exception e) {
                // Self-heal invalidated key / corrupted ciphertext so next login works cleanly
                if (e instanceof java.security.UnrecoverableKeyException || e instanceof java.security.InvalidKeyException) {
                    resetVaultKeyAndPrefs(ctx);
                } else {
                    prefs.edit().remove(key).commit();
                }
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("value", JSObject.NULL);
                err.put("error", "Secure vault entry invalidated.");
                call.resolve(err);
            }
        }
    }

    @PluginMethod
    public void deleteSecureSecret(PluginCall call) {
        String key = call.getString("key", "");
        Context ctx = getContext();
        boolean committed = true;
        if (ctx != null && isValidSecretKey(key)) {
            synchronized (VAULT_LOCK) {
                committed = getVaultPrefs(ctx).edit().remove(key).commit();
            }
        }
        JSObject ok = new JSObject();
        ok.put("ok", committed);
        call.resolve(ok);
    }

    @PluginMethod
    public void clearSecureSecrets(PluginCall call) {
        Context ctx = getContext();
        boolean committed = true;
        if (ctx != null) {
            synchronized (VAULT_LOCK) {
                committed = getVaultPrefs(ctx).edit().clear().commit();
            }
        }
        JSObject ok = new JSObject();
        ok.put("ok", committed);
        call.resolve(ok);
    }

    @PluginMethod
    public void setScreenPrivacy(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Boolean recentsBlockedArg = call.getBoolean("recentsBlocked");
        final boolean recentsBlocked = recentsBlockedArg != null ? recentsBlockedArg : enabled;
        final Activity act = getActivity();
        Context ctx = getContext();
        if (ctx != null) {
            try {
                ctx.getApplicationContext()
                    .getSharedPreferences(MainActivity.SECURITY_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(MainActivity.PREF_COLD_START_PRIVACY, enabled)
                    .putBoolean(MainActivity.PREF_RECENTS_PRIVACY, recentsBlocked)
                    .apply();
            } catch (Exception ignored) {
                // Best-effort preference sync
            }
        }
        if (act == null || act.isFinishing() || act.isDestroyed()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        act.runOnUiThread(() -> {
            try {
                if (act.getWindow() != null) {
                    if (enabled) {
                        act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    } else {
                        act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    act.setRecentsScreenshotEnabled(!recentsBlocked);
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("enabled", enabled);
                ret.put("recentsBlocked", recentsBlocked);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                call.resolve(ret);
            }
        });
    }

    // -------------------------------------------------------------------------
    // Native Android BiometricPrompt Authentication (Fingerprint / Face / PIN)
    // -------------------------------------------------------------------------

    private int resolveAllowedAuthenticators(boolean allowDeviceCredential) {
        if (allowDeviceCredential) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return (
                    BiometricManager.Authenticators.BIOMETRIC_STRONG |
                    BiometricManager.Authenticators.BIOMETRIC_WEAK |
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
                );
            }
            // AndroidX Biometric 1.1.0 forbids BIOMETRIC_STRONG | DEVICE_CREDENTIAL on API 28-29
            return (
                BiometricManager.Authenticators.BIOMETRIC_WEAK |
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
            );
        }
        return (
            BiometricManager.Authenticators.BIOMETRIC_STRONG |
            BiometricManager.Authenticators.BIOMETRIC_WEAK
        );
    }

    @PluginMethod
    public void getBiometricStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (ctx == null) {
            ret.put("available", false);
            ret.put("enrolled", false);
            ret.put("deviceCredentialAvailable", false);
            ret.put("reason", "context_unavailable");
            call.resolve(ret);
            return;
        }
        try {
            BiometricManager bm = BiometricManager.from(ctx);
            int bioOnlyCode = bm.canAuthenticate(resolveAllowedAuthenticators(false));
            int bioOrPinCode = bm.canAuthenticate(resolveAllowedAuthenticators(true));
            boolean bioReady = bioOnlyCode == BiometricManager.BIOMETRIC_SUCCESS;
            boolean anyReady = bioOrPinCode == BiometricManager.BIOMETRIC_SUCCESS;
            ret.put("available", anyReady);
            ret.put("enrolled", bioReady);
            ret.put("deviceCredentialAvailable", anyReady);
            if (bioReady) {
                ret.put("biometryType", "biometric");
                ret.put("reason", "ready");
            } else if (anyReady) {
                ret.put("biometryType", "device_credential");
                ret.put("reason", "pin_or_pattern_only");
            } else if (bioOrPinCode == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED) {
                ret.put("biometryType", "none");
                ret.put("reason", "none_enrolled");
            } else if (bioOrPinCode == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE) {
                ret.put("biometryType", "none");
                ret.put("reason", "no_hardware");
            } else {
                ret.put("biometryType", "none");
                ret.put("reason", "unavailable_" + bioOrPinCode);
            }
            call.resolve(ret);
        } catch (Exception e) {
            ret.put("available", false);
            ret.put("enrolled", false);
            ret.put("deviceCredentialAvailable", false);
            ret.put("reason", "error");
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void authenticateBiometric(PluginCall call) {
        Activity rawActivity = getActivity();
        if (!(rawActivity instanceof FragmentActivity)) {
            JSObject err = new JSObject();
            err.put("authenticated", false);
            err.put("errorCode", "activity_unavailable");
            err.put("errorMessage", "Biometric verification requires an active screen.");
            call.resolve(err);
            return;
        }
        if (!isBiometricPromptActive.compareAndSet(false, true)) {
            JSObject err = new JSObject();
            err.put("authenticated", false);
            err.put("errorCode", "already_in_progress");
            err.put("errorMessage", "Biometric verification is already open.");
            call.resolve(err);
            return;
        }

        final FragmentActivity activity = (FragmentActivity) rawActivity;
        final String title = call.getString("title", "Verify Identity");
        final String subtitle = call.getString("subtitle", "Confirm with biometrics or device PIN");
        final String description = call.getString("description", "");
        final boolean allowDeviceCredential = Boolean.TRUE.equals(call.getBoolean("allowDeviceCredential", true));
        final int authenticators = resolveAllowedAuthenticators(allowDeviceCredential);
        final AtomicBoolean resolved = new AtomicBoolean(false);

        activity.runOnUiThread(() -> {
            try {
                // Guard against AndroidX BiometricPrompt silent no-op when Activity is finishing or state is saved!
                if (
                    activity.isFinishing() ||
                    activity.isDestroyed() ||
                    activity.getSupportFragmentManager().isStateSaved()
                ) {
                    isBiometricPromptActive.set(false);
                    if (resolved.compareAndSet(false, true)) {
                        JSObject err = new JSObject();
                        err.put("authenticated", false);
                        err.put("errorCode", "activity_not_ready");
                        err.put("errorMessage", "Screen is transitioning. Please tap Unlock again.");
                        call.resolve(err);
                    }
                    return;
                }
                BiometricManager bm = BiometricManager.from(activity);
                if (bm.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
                    isBiometricPromptActive.set(false);
                    if (resolved.compareAndSet(false, true)) {
                        JSObject err = new JSObject();
                        err.put("authenticated", false);
                        err.put("errorCode", "not_available");
                        err.put("errorMessage", "No biometrics or screen lock enrolled on this device.");
                        call.resolve(err);
                    }
                    return;
                }

                Executor mainExecutor = ContextCompat.getMainExecutor(activity);
                BiometricPrompt prompt = new BiometricPrompt(
                    activity,
                    mainExecutor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            super.onAuthenticationSucceeded(result);
                            isBiometricPromptActive.set(false);
                            if (resolved.compareAndSet(false, true)) {
                                JSObject ok = new JSObject();
                                ok.put("authenticated", true);
                                call.resolve(ok);
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            super.onAuthenticationError(errorCode, errString);
                            isBiometricPromptActive.set(false);
                            if (resolved.compareAndSet(false, true)) {
                                JSObject err = new JSObject();
                                err.put("authenticated", false);
                                err.put("errorCode", String.valueOf(errorCode));
                                err.put("errorMessage", errString.toString());
                                call.resolve(err);
                            }
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            super.onAuthenticationFailed();
                            // User can retry within the system dialog; do not resolve yet.
                        }
                    }
                );

                BiometricPrompt.PromptInfo.Builder infoBuilder = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title != null && !title.trim().isEmpty() ? title : "Verify Identity")
                    .setAllowedAuthenticators(authenticators);

                if (subtitle != null && !subtitle.trim().isEmpty()) {
                    infoBuilder.setSubtitle(subtitle);
                }
                if (description != null && !description.trim().isEmpty()) {
                    infoBuilder.setDescription(description);
                }
                if (!allowDeviceCredential) {
                    infoBuilder.setNegativeButtonText("Cancel");
                }

                prompt.authenticate(infoBuilder.build());
            } catch (Exception e) {
                isBiometricPromptActive.set(false);
                if (resolved.compareAndSet(false, true)) {
                    JSObject err = new JSObject();
                    err.put("authenticated", false);
                    err.put("errorCode", "exception");
                    err.put("errorMessage", e.getMessage() != null ? e.getMessage() : "Biometric prompt failed.");
                    call.resolve(err);
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // Tier 2 Security: Anti-Tamper, Root / Frida / Debugger Detection & Play Integrity
    // -------------------------------------------------------------------------

    private boolean isPackageInstalledSafe(PackageManager pm, String packageName) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0));
            } else {
                pm.getPackageInfo(packageName, 0);
            }
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean detectRootIndicators(Context ctx) {
        if (Build.TAGS != null && Build.TAGS.toLowerCase(Locale.US).contains("test-keys")) {
            return true;
        }
        for (String path : ROOT_BINARY_PATHS) {
            try {
                if (new File(path).exists()) {
                    return true;
                }
            } catch (Exception ignored) {
                // ignore permission errors
            }
        }
        if (ctx != null) {
            PackageManager pm = ctx.getPackageManager();
            for (String pkg : ROOT_MANAGEMENT_PACKAGES) {
                if (isPackageInstalledSafe(pm, pkg)) {
                    return true;
                }
            }
        }
        return false;
    }

    private boolean detectHookingFramework() {
        // 1. Check loaded classes for Xposed / Substrate bridges
        String[] hookClasses = new String[] {
            "de.robv.android.xposed.XposedBridge",
            "de.robv.android.xposed.XC_MethodHook",
            "com.saurik.substrate.MS$2",
        };
        for (String cls : hookClasses) {
            try {
                Class.forName(cls);
                return true;
            } catch (Throwable ignored) {
                // Expected on clean devices
            }
        }
        // 2. Full scan of mapped path entries in /proc/self/maps (skips anonymous VMAs quickly,
        //    inspects ONLY the pathname column with precise hooking library signatures to prevent
        //    both stock-device false positives and late-injected Frida false negatives).
        File mapsFile = new File("/proc/self/maps");
        if (mapsFile.exists() && mapsFile.canRead()) {
            try (BufferedReader reader = new BufferedReader(new FileReader(mapsFile))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    int pathIdx = line.indexOf('/');
                    if (pathIdx < 0) {
                        pathIdx = line.indexOf("memfd:");
                    }
                    if (pathIdx < 0) continue;
                    String mappedPath = line.substring(pathIdx).toLowerCase(Locale.US);
                    for (String sig : HOOK_MAP_SIGNATURES) {
                        if (mappedPath.contains(sig)) {
                            return true;
                        }
                    }
                }
            } catch (Exception ignored) {
                // Non-fatal if SELinux restricts /proc/self/maps
            }
        }
        return false;
    }

    private boolean detectEmulatorHeuristic() {
        if (cachedEmulatorFlag != null) return cachedEmulatorFlag;
        String fp = Build.FINGERPRINT != null ? Build.FINGERPRINT.toLowerCase(Locale.US) : "";
        String model = Build.MODEL != null ? Build.MODEL.toLowerCase(Locale.US) : "";
        String hw = Build.HARDWARE != null ? Build.HARDWARE.toLowerCase(Locale.US) : "";
        String product = Build.PRODUCT != null ? Build.PRODUCT.toLowerCase(Locale.US) : "";
        String brand = Build.BRAND != null ? Build.BRAND.toLowerCase(Locale.US) : "";
        String device = Build.DEVICE != null ? Build.DEVICE.toLowerCase(Locale.US) : "";
        boolean detected = (
            fp.startsWith("generic") ||
            fp.startsWith("unknown") ||
            fp.contains("emulator") ||
            fp.contains("vbox") ||
            model.contains("google_sdk") ||
            model.contains("emulator") ||
            model.contains("android sdk built for") ||
            hw.contains("goldfish") ||
            hw.contains("ranchu") ||
            product.contains("sdk_gphone") ||
            product.contains("emulator") ||
            (brand.startsWith("generic") && device.startsWith("generic"))
        );
        cachedEmulatorFlag = detected;
        return detected;
    }

    private JSObject buildFailClosedIntegrityResult(String reason) {
        JSObject ret = new JSObject();
        boolean failClosed = !BuildConfig.DEBUG;
        JSArray reasons = new JSArray();
        reasons.put(reason);
        ret.put("ok", false);
        ret.put("compromised", failClosed);
        ret.put("liveTradingBlocked", failClosed);
        ret.put("riskLevel", failClosed ? "blocked" : "warn");
        ret.put("reasons", reasons);
        ret.put("isRooted", false);
        ret.put("isHookDetected", false);
        ret.put("isDebuggerAttached", false);
        ret.put("isRepackaged", false);
        ret.put("isDebuggable", BuildConfig.DEBUG);
        ret.put("isEmulator", false);
        ret.put("packageName", EXPECTED_PACKAGE_NAME);
        ret.put("signingCertSha256", "");
        ret.put("distributionChannel", BuildConfig.DISTRIBUTION_CHANNEL);
        ret.put("playIntegrityAvailable", false);
        return ret;
    }

    @PluginMethod
    public void getDeviceIntegrityStatus(PluginCall call) {
        final Context rawCtx = getContext();
        if (rawCtx == null) {
            call.resolve(buildFailClosedIntegrityResult("integrity_context_unavailable"));
            return;
        }
        final Context ctx = rawCtx.getApplicationContext();
        try {
            integrityExecutor.execute(() -> {
                try {
                    ApplicationInfo appInfo = ctx.getApplicationInfo();
                    boolean manifestDebuggable = (appInfo.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
                    boolean manifestTamperedDebuggable = manifestDebuggable && !BuildConfig.DEBUG;
                    boolean isDebuggerAttached = Debug.isDebuggerConnected() || Debug.waitingForDebugger();
                    boolean isRooted = detectRootIndicators(ctx);
                    boolean isHookDetected = detectHookingFramework();
                    boolean isEmulator = detectEmulatorHeuristic();
                    String pkgName = ctx.getPackageName() != null ? ctx.getPackageName() : "";
                    String signingCertSha256 = getPrimaryInstalledSigningCertSha256(ctx);
                    String expectedReleaseCert = BuildConfig.EXPECTED_RELEASE_SIGNING_CERT_SHA256 != null
                        ? BuildConfig.EXPECTED_RELEASE_SIGNING_CERT_SHA256.trim().toLowerCase(Locale.US)
                        : "";
                    boolean certTampered = isReleaseSigningCertMismatch(
                        BuildConfig.DEBUG,
                        expectedReleaseCert,
                        signingCertSha256
                    );
                    boolean isRepackaged = !EXPECTED_PACKAGE_NAME.equals(pkgName) || certTampered;
                    boolean playServicesPresent = isPackageInstalledSafe(ctx.getPackageManager(), "com.android.vending");

                    List<String> reasons = new ArrayList<>();
                    if (isRooted) reasons.add("root_detected");
                    if (isHookDetected) reasons.add("hooking_framework_detected");
                    if (isDebuggerAttached) reasons.add("debugger_attached");
                    if (!EXPECTED_PACKAGE_NAME.equals(pkgName)) reasons.add("package_tampered");
                    if (certTampered) reasons.add("signing_cert_tampered");
                    if (manifestTamperedDebuggable) reasons.add("manifest_debuggable_tampered");
                    else if (BuildConfig.DEBUG) reasons.add("debuggable_build");
                    if (isEmulator) reasons.add("emulator_environment");

                    boolean compromised =
                        isRooted ||
                        isHookDetected ||
                        isDebuggerAttached ||
                        isRepackaged ||
                        manifestTamperedDebuggable;
                    // Gate debug exemption strictly on compile-time !BuildConfig.DEBUG (never runtime FLAG_DEBUGGABLE!)
                    boolean liveTradingBlocked = compromised && !BuildConfig.DEBUG;
                    String riskLevel = liveTradingBlocked
                        ? "blocked"
                        : (compromised || BuildConfig.DEBUG || isEmulator ? "warn" : "clean");

                    JSArray reasonsArr = new JSArray();
                    for (String r : reasons) {
                        reasonsArr.put(r);
                    }

                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("compromised", compromised);
                    ret.put("liveTradingBlocked", liveTradingBlocked);
                    ret.put("riskLevel", riskLevel);
                    ret.put("reasons", reasonsArr);
                    ret.put("isRooted", isRooted);
                    ret.put("isHookDetected", isHookDetected);
                    ret.put("isDebuggerAttached", isDebuggerAttached);
                    ret.put("isRepackaged", isRepackaged);
                    ret.put("isDebuggable", BuildConfig.DEBUG);
                    ret.put("isEmulator", isEmulator);
                    ret.put("packageName", pkgName);
                    ret.put("signingCertSha256", signingCertSha256 != null ? signingCertSha256 : "");
                    ret.put("distributionChannel", BuildConfig.DISTRIBUTION_CHANNEL);
                    ret.put("playIntegrityAvailable", playServicesPresent);
                    call.resolve(ret);
                } catch (Throwable t) {
                    call.resolve(buildFailClosedIntegrityResult("integrity_probe_error"));
                }
            });
        } catch (Throwable submitErr) {
            call.resolve(buildFailClosedIntegrityResult("integrity_executor_unavailable"));
        }
    }

    @PluginMethod
    public void requestPlayIntegrityToken(PluginCall call) {
        Context ctx = getContext();
        String nonce = call.getString("nonce", "");
        String cloudProjectStr = call.getString("cloudProjectNumber", "");
        if (ctx == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("available", false);
            err.put("errorCode", "context_unavailable");
            err.put("errorMessage", "Android context unavailable.");
            call.resolve(err);
            return;
        }
        if (nonce == null || nonce.trim().length() < 16 || nonce.trim().length() > 500) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("available", false);
            err.put("errorCode", "invalid_nonce");
            err.put("errorMessage", "A server-issued Base64URL nonce (>= 16 chars) is required.");
            call.resolve(err);
            return;
        }
        try {
            IntegrityManager integrityManager = IntegrityManagerFactory.create(ctx.getApplicationContext());
            IntegrityTokenRequest.Builder reqBuilder = IntegrityTokenRequest.builder().setNonce(nonce.trim());
            if (cloudProjectStr != null && cloudProjectStr.trim().matches("^\\d{1,19}$")) {
                reqBuilder.setCloudProjectNumber(Long.parseLong(cloudProjectStr.trim()));
            }
            integrityManager
                .requestIntegrityToken(reqBuilder.build())
                .addOnSuccessListener(response -> {
                    JSObject ok = new JSObject();
                    ok.put("ok", true);
                    ok.put("available", true);
                    ok.put("token", response != null && response.token() != null ? response.token() : "");
                    call.resolve(ok);
                })
                .addOnFailureListener(ex -> {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("available", false);
                    if (ex instanceof IntegrityServiceException) {
                        err.put("errorCode", String.valueOf(((IntegrityServiceException) ex).getErrorCode()));
                    } else {
                        err.put("errorCode", "integrity_request_failed");
                    }
                    err.put(
                        "errorMessage",
                        ex.getMessage() != null ? ex.getMessage() : "Play Integrity attestation unavailable."
                    );
                    call.resolve(err);
                });
        } catch (Throwable t) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("available", false);
            err.put("errorCode", "play_integrity_unavailable");
            err.put("errorMessage", "Google Play Integrity is unavailable on this device.");
            call.resolve(err);
        }
    }

    /**
     * Shares a user-initiated chart snapshot PNG (including drawn levels & overlays) via Android's
     * native Share Sheet using a private FileProvider URI — works cleanly even when FLAG_SECURE
     * screenshot prevention is active, without requesting external storage permissions.
     */
    @PluginMethod
    public void shareChartImage(PluginCall call) {
        Context ctx = getContext();
        Activity activity = getActivity();
        if (ctx == null || activity == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Android activity unavailable.");
            call.resolve(err);
            return;
        }
        String rawData = call.getString("base64Png", "");
        String rawFileName = call.getString("fileName", "insiderview-chart.png");
        String title = call.getString("title", "Share Chart");
        String text = call.getString("text", "");

        if (rawData == null || rawData.trim().isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Empty chart image payload.");
            call.resolve(err);
            return;
        }

        final String base64Clean = rawData.contains(",")
            ? rawData.substring(rawData.indexOf(',') + 1).trim()
            : rawData.trim();

        String sanitizedName = (rawFileName != null ? rawFileName : "insiderview-chart.png")
            .replaceAll("[^A-Za-z0-9._-]", "_");
        if (sanitizedName.isEmpty() || sanitizedName.startsWith(".")) {
            sanitizedName = "insiderview-chart.png";
        }
        if (!sanitizedName.toLowerCase(Locale.US).endsWith(".png")) {
            sanitizedName = sanitizedName + ".png";
        }
        final String safeFileName = sanitizedName;
        final String safeTitle = title != null && !title.trim().isEmpty() ? title.trim() : "Share Chart";
        final String safeText = text != null ? text.trim() : "";

        if (base64Clean.length() > MAX_SHARED_CHART_BASE64_CHARS) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Chart image payload exceeds maximum allowed size.");
            call.resolve(err);
            return;
        }

        mediaExecutor.execute(() -> {
            try {
                byte[] pngBytes = Base64.decode(base64Clean, Base64.DEFAULT);
                if (pngBytes == null || pngBytes.length < 64 || pngBytes.length > MAX_SHARED_CHART_BYTES) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Chart image size is out of valid bounds.");
                    call.resolve(err);
                    return;
                }
                if (!hasValidPngHeader(pngBytes)) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Chart image payload is not a valid PNG file.");
                    call.resolve(err);
                    return;
                }

                File shareDir = new File(ctx.getCacheDir(), SHARED_CHARTS_CACHE_SUBDIR);
                if (!shareDir.exists() && !shareDir.mkdirs()) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Could not initialize chart share cache.");
                    call.resolve(err);
                    return;
                }

                // Prune older shared snapshots (> 60 minutes) to keep cache tidy
                long cutoffMs = System.currentTimeMillis() - (60L * 60L * 1000L);
                File[] existing = shareDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        if (f.isFile() && f.lastModified() < cutoffMs) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }

                File outFile = new File(shareDir, safeFileName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(pngBytes);
                    fos.flush();
                }

                String authority = ctx.getPackageName() + ".chartshareprovider";
                Uri contentUri = FileProvider.getUriForFile(ctx, authority, outFile);

                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("image/png");
                sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                if (!safeText.isEmpty()) {
                    sendIntent.putExtra(Intent.EXTRA_TEXT, safeText);
                }
                sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                sendIntent.setClipData(ClipData.newRawUri(safeTitle, contentUri));

                Intent chooser = Intent.createChooser(sendIntent, safeTitle);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || activity.isDestroyed()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Activity is no longer active.");
                        call.resolve(err);
                        return;
                    }
                    try {
                        activity.startActivity(chooser);
                        JSObject ok = new JSObject();
                        ok.put("ok", true);
                        ok.put("method", "android_native_share");
                        call.resolve(ok);
                    } catch (Throwable launchErr) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", launchErr.getMessage() != null ? launchErr.getMessage() : "Unable to open Android share sheet.");
                        call.resolve(err);
                    }
                });
            } catch (Throwable t) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", t.getMessage() != null ? t.getMessage() : "Failed to prepare chart image.");
                call.resolve(err);
            }
        });
    }

    /**
     * Saves a rendered chart PNG snapshot directly into the device Gallery (`Pictures/Insiderview`)
     * using scoped MediaStore on Android 10+ (zero runtime storage permissions required) and
     * MediaScannerConnection on legacy Android 9 and below.
     */
    @PluginMethod
    public void saveChartImageToGallery(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Android context unavailable.");
            call.resolve(err);
            return;
        }
        String rawData = call.getString("base64Png", "");
        String rawFileName = call.getString("fileName", "insiderview-chart.png");
        if (rawData == null || rawData.trim().isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Empty chart image payload.");
            call.resolve(err);
            return;
        }

        final String base64Clean = rawData.contains(",")
            ? rawData.substring(rawData.indexOf(',') + 1).trim()
            : rawData.trim();

        String sanitizedName = (rawFileName != null ? rawFileName : "insiderview-chart.png")
            .replaceAll("[^A-Za-z0-9._-]", "_");
        if (sanitizedName.isEmpty() || sanitizedName.startsWith(".")) {
            sanitizedName = "insiderview-chart.png";
        }
        if (!sanitizedName.toLowerCase(Locale.US).endsWith(".png")) {
            sanitizedName = sanitizedName + ".png";
        }
        final String safeFileName = sanitizedName;

        if (base64Clean.length() > MAX_SHARED_CHART_BASE64_CHARS) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Chart image payload exceeds maximum allowed size.");
            call.resolve(err);
            return;
        }

        mediaExecutor.execute(() -> {
            try {
                byte[] pngBytes = Base64.decode(base64Clean, Base64.DEFAULT);
                if (pngBytes == null || pngBytes.length < 64 || pngBytes.length > MAX_SHARED_CHART_BYTES) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Chart image size is out of valid bounds.");
                    call.resolve(err);
                    return;
                }
                if (!hasValidPngHeader(pngBytes)) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Chart image payload is not a valid PNG file.");
                    call.resolve(err);
                    return;
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = ctx.getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, safeFileName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                    values.put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + File.separator + "Insiderview"
                    );
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);

                    Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    Uri itemUri = resolver.insert(collection, values);
                    if (itemUri == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Unable to create MediaStore gallery entry.");
                        call.resolve(err);
                        return;
                    }
                    try {
                        try (OutputStream os = resolver.openOutputStream(itemUri)) {
                            if (os == null) {
                                throw new IllegalStateException("Could not open MediaStore output stream.");
                            }
                            os.write(pngBytes);
                            os.flush();
                        }
                        ContentValues publishValues = new ContentValues();
                        publishValues.put(MediaStore.Images.Media.IS_PENDING, 0);
                        resolver.update(itemUri, publishValues, null, null);
                    } catch (Throwable writeErr) {
                        try {
                            resolver.delete(itemUri, null, null);
                        } catch (Throwable ignored) {
                            // Ignore cleanup error
                        }
                        throw writeErr;
                    }

                    JSObject ok = new JSObject();
                    ok.put("ok", true);
                    ok.put("method", "android_gallery");
                    ok.put("fileName", safeFileName);
                    ok.put("album", "Pictures/Insiderview");
                    call.resolve(ok);
                    return;
                }

                // Android 9 (API 28) and below fallback
                boolean usedPrivateFallback = false;
                File picturesRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES);
                File albumDir = new File(picturesRoot, "Insiderview");
                if (!albumDir.exists() && !albumDir.mkdirs()) {
                    usedPrivateFallback = true;
                    File appPics = ctx.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
                    if (appPics == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Pictures storage directory is unavailable.");
                        call.resolve(err);
                        return;
                    }
                    albumDir = new File(appPics, "Insiderview");
                    if (!albumDir.exists() && !albumDir.mkdirs()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Could not create Insiderview gallery folder.");
                        call.resolve(err);
                        return;
                    }
                }

                File outFile = new File(albumDir, safeFileName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(pngBytes);
                    fos.flush();
                }

                if (!usedPrivateFallback) {
                    MediaScannerConnection.scanFile(
                        ctx,
                        new String[] { outFile.getAbsolutePath() },
                        new String[] { "image/png" },
                        null
                    );
                }

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("method", usedPrivateFallback ? "android_app_pictures" : "android_gallery");
                ok.put("fileName", safeFileName);
                ok.put("album", usedPrivateFallback ? "App Pictures/Insiderview" : "Pictures/Insiderview");
                ok.put("privateFallback", usedPrivateFallback);
                call.resolve(ok);
            } catch (Throwable t) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", t.getMessage() != null ? t.getMessage() : "Failed to save chart to gallery.");
                call.resolve(err);
            }
        });
    }
}
