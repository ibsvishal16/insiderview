package com.insiderview.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.Display;
import android.view.WindowManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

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
    private static final long MIN_VALID_APK_BYTES = 512L * 1024L; // 512 KB sanity floor

    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean isDownloadingUpdate = new AtomicBoolean(false);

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
        try {
            updateExecutor.shutdownNow();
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

    private boolean isTrustedUpdateUrl(String rawUrl) {
        if (rawUrl == null || !rawUrl.startsWith("https://")) return false;
        try {
            Uri uri = Uri.parse(rawUrl);
            String host = uri.getHost();
            String path = uri.getPath();
            if (host == null) return false;
            String lower = host.toLowerCase(Locale.US);
            if (lower.equals("github.com") || lower.equals("www.github.com")) {
                return path != null && path.toLowerCase(Locale.US).startsWith("/ibsvishal16/insiderview/");
            }
            return (
                lower.equals("objects.githubusercontent.com") ||
                lower.equals("release-assets.githubusercontent.com") ||
                lower.endsWith(".githubusercontent.com") ||
                lower.equals("insiderview-cloud-sync.insiderview-app.workers.dev")
            );
        } catch (Exception e) {
            return false;
        }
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
        if (file == null || !file.exists() || file.length() < MIN_VALID_APK_BYTES) {
            return false;
        }
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] magic = new byte[4];
            if (fis.read(magic) != 4) return false;
            if (magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04) {
                return false;
            }
        } catch (Exception e) {
            return false;
        }
        if (ctx != null) {
            try {
                PackageInfo archiveInfo = ctx.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), 0);
                if (archiveInfo == null || archiveInfo.packageName == null) {
                    return false;
                }
                if (!ctx.getPackageName().equals(archiveInfo.packageName)) {
                    return false;
                }
            } catch (Exception e) {
                return false;
            }
        }
        return true;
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

    private void launchPackageInstallerAndResolve(Context ctx, File apkFile, PluginCall call, long finalSize) {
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
            try {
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
        try {
            updateExecutor.execute(() -> {
                try {
                    File apkFile = getUpdateApkFile(ctx, version);
                    if (!isValidApkArchive(ctx, apkFile)) {
                        if (apkFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            apkFile.delete();
                        }
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("stage", "not_cached");
                        ret.put("error", "Cached update APK not found. Tap Update Now to download.");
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
                    launchPackageInstallerAndResolve(ctx, apkFile, call, apkFile.length());
                } catch (Exception e) {
                    emitUpdateProgress("error", 0, 0, 0, e.getMessage());
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("stage", "error");
                    ret.put("error", "Failed to launch installer: " + e.getMessage());
                    call.resolve(ret);
                }
            });
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("stage", "error");
            ret.put("error", "Updater worker unavailable: " + ex.getMessage());
            call.resolve(ret);
        }
    }

    /**
     * Downloads the signed APK directly into app-private cache (never exposed in File Manager / Downloads),
     * streams live 0-100% progress to JS, validates the APK header, and launches Android PackageInstaller directly.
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
        if (!isTrustedUpdateUrl(urlStr)) {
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
            try {
                // Fast-path: if already cached and valid, skip re-downloading!
                if (!isValidApkArchive(ctx, targetFile)) {
                    if (targetFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        targetFile.delete();
                    }
                    // Remove older cached APKs before downloading new version
                    File cacheDir = targetFile.getParentFile();
                    if (cacheDir != null && cacheDir.exists()) {
                        File[] oldFiles = cacheDir.listFiles();
                        if (oldFiles != null) {
                            for (File old : oldFiles) {
                                if (old.isFile() && !old.equals(targetFile)) {
                                    //noinspection ResultOfMethodCallIgnored
                                    old.delete();
                                }
                            }
                        }
                    }

                    emitUpdateProgress("downloading", 0, 0, 0, null);

                    // Follow up to 6 HTTPS redirects cleanly (GitHub Releases -> CDN signed asset URL)
                    String currentUrl = urlStr;
                    HttpURLConnection conn = null;
                    int statusCode = -1;
                    for (int hop = 0; hop < 6; hop++) {
                        URL u = new URL(currentUrl);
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
                            currentUrl = resolved.toString();
                            if (!isTrustedUpdateUrl(currentUrl)) {
                                throw new Exception("Blocked untrusted update redirect.");
                            }
                            continue;
                        }
                        statusCode = code;
                        break;
                    }

                    if (conn == null || statusCode < 0) {
                        throw new Exception("Too many redirects while connecting to update server.");
                    }
                    if (statusCode < 200 || statusCode >= 300) {
                        conn.disconnect();
                        throw new Exception("Update server returned HTTP " + statusCode);
                    }

                    long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                        ? conn.getContentLengthLong()
                        : conn.getContentLength();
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
                            out.write(buf, 0, read);
                            downloadedBytes += read;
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
                    } finally {
                        conn.disconnect();
                    }

                    emitUpdateProgress("verifying", 99, downloadedBytes, Math.max(totalBytes, downloadedBytes), null);
                    if (totalBytes > 0 && downloadedBytes != totalBytes) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        throw new Exception(
                            "Incomplete APK download (" + downloadedBytes + " / " + totalBytes + " bytes)."
                        );
                    }
                    if (!isValidApkArchive(ctx, partFile)) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        throw new Exception("Downloaded update file failed APK integrity verification.");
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

                launchPackageInstallerAndResolve(ctx, targetFile, call, finalSize);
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
                isDownloadingUpdate.set(false);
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
        String url = call.getString("url", "");
        if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
            call.reject("Invalid URL");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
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
        ret.put("displayRefreshRateHz", currentRefreshHz);
        ret.put("maxSupportedRefreshRateHz", maxRefreshHz);
        call.resolve(ret);
    }
}
