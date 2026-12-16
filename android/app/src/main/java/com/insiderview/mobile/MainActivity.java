package com.insiderview.mobile;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        EdgeToEdge.enable(
            this,
            SystemBarStyle.dark(Color.TRANSPARENT),
            SystemBarStyle.dark(Color.TRANSPARENT)
        );
        registerPlugin(InsiderviewNativePlugin.class);
        super.onCreate(savedInstanceState);
        applyHighRefreshRateDisplayMode();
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
