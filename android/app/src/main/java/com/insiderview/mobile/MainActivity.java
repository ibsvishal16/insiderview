package com.insiderview.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    static final String SECURITY_PREFS_NAME = "insiderview_security_prefs_v1";
    static final String PREF_COLD_START_PRIVACY = "cold_start_screen_privacy";
    static final String PREF_RECENTS_PRIVACY = "recents_screenshot_blocked";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        EdgeToEdge.enable(
            this,
            SystemBarStyle.dark(Color.TRANSPARENT),
            SystemBarStyle.dark(Color.TRANSPARENT)
        );
        // Tier 2 Cold-Start Screen Privacy: apply FLAG_SECURE & Recents blocking synchronously
        // BEFORE WebView renders frame 0 so login/balances never leak before JS hydration completes.
        applyColdStartScreenPrivacy();
        registerPlugin(InsiderviewNativePlugin.class);
        // Disable WebView DevTools debugging strictly based on compile-time !BuildConfig.DEBUG
        // (cannot be bypassed by repackaging AndroidManifest.xml with android:debuggable="true")
        try {
            if (!BuildConfig.DEBUG) {
                WebView.setWebContentsDebuggingEnabled(false);
            }
        } catch (Exception ignored) {
            // ignore
        }
        super.onCreate(savedInstanceState);
        hardenWebViewSecurity();
        applyHighRefreshRateDisplayMode();
    }

    @Override
    protected void load() {
        super.load();
        hardenWebViewSecurity();
    }

    private void applyColdStartScreenPrivacy() {
        try {
            SharedPreferences prefs = getApplicationContext().getSharedPreferences(
                SECURITY_PREFS_NAME,
                Context.MODE_PRIVATE
            );
            boolean coldStartPrivacy = prefs.getBoolean(PREF_COLD_START_PRIVACY, true);
            boolean recentsBlocked = prefs.getBoolean(PREF_RECENTS_PRIVACY, true);
            Window window = getWindow();
            if (window != null && coldStartPrivacy) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                setRecentsScreenshotEnabled(!recentsBlocked);
            }
        } catch (Exception ignored) {
            // Best-effort cold-start privacy
        }
    }

    /**
     * Tier 1 & Tier 2 Android WebView Security Hardening:
     * - Disables remote WebView DevTools debugging in release builds (!BuildConfig.DEBUG)
     * - Disables file://, content://, universal file access, geolocation & mixed HTTP content
     * - Enables Google Safe Browsing on Android 8+ (API 26+)
     */
    @SuppressWarnings("deprecation")
    private void hardenWebViewSecurity() {
        try {
            if (!BuildConfig.DEBUG) {
                WebView.setWebContentsDebuggingEnabled(false);
            }
            if (this.bridge != null && this.bridge.getWebView() != null) {
                WebSettings settings = this.bridge.getWebView().getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setAllowFileAccessFromFileURLs(false);
                settings.setAllowUniversalAccessFromFileURLs(false);
                settings.setGeolocationEnabled(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    settings.setSafeBrowsingEnabled(true);
                }
            }
        } catch (Exception ignored) {
            // Never block startup on OEM WebView quirks
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applyHighRefreshRateDisplayMode();
    }

    /**
     * Opts the activity window into the device's highest supported refresh rate
     * (90Hz / 120Hz / 144Hz on LTPO/AMOLED Android devices) at the current native
     * resolution so Chromium WebView rAF & canvas chart gestures render beyond 60 FPS.
     */
    @SuppressWarnings("deprecation")
    private void applyHighRefreshRateDisplayMode() {
        try {
            Window window = getWindow();
            if (window == null) return;
            Display display = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display = getDisplay();
            }
            if (display == null) {
                WindowManager wm = getWindowManager();
                if (wm != null) {
                    display = wm.getDefaultDisplay();
                }
            }
            if (display == null) return;

            WindowManager.LayoutParams lp = window.getAttributes();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Display.Mode currentMode = display.getMode();
                Display.Mode[] supportedModes = display.getSupportedModes();
                Display.Mode bestMode = currentMode;
                if (currentMode != null && supportedModes != null) {
                    int curW = currentMode.getPhysicalWidth();
                    int curH = currentMode.getPhysicalHeight();
                    for (Display.Mode mode : supportedModes) {
                        if (mode.getPhysicalWidth() == curW && mode.getPhysicalHeight() == curH) {
                            if (bestMode == null || mode.getRefreshRate() > bestMode.getRefreshRate()) {
                                bestMode = mode;
                            }
                        }
                    }
                }
                if (bestMode != null) {
                    lp.preferredDisplayModeId = bestMode.getModeId();
                    lp.preferredRefreshRate = bestMode.getRefreshRate();
                    window.setAttributes(lp);
                }
            } else {
                float hz = display.getRefreshRate();
                if (hz >= 60.0f) {
                    lp.preferredRefreshRate = hz;
                    window.setAttributes(lp);
                }
            }
        } catch (Exception ignored) {
            // Best-effort high refresh opt-in; never block startup on OEM display quirks
        }
    }
}
