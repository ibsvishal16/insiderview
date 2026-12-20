package com.insiderview.mobile;

import androidx.core.content.FileProvider;

/**
 * Dedicated FileProvider for user-initiated chart PNG snapshots stored in private cache
 * (`cache/shared_charts/`). Works identically in both `direct` APK and `play` AAB flavors
 * without requesting any storage permissions or conflicting with Capacitor's FileProvider.
 */
public class ChartShareFileProvider extends FileProvider {}
