package com.insiderview.mobile;

import androidx.core.content.FileProvider;

/**
 * Dedicated FileProvider for in-app APK updates stored in private cache (`cache/updates/`).
 * Subclassing FileProvider avoids any AndroidManifest merger conflict with Capacitor's default FileProvider.
 */
public class UpdateFileProvider extends FileProvider {}
