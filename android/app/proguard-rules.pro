# ==============================================================================
# Insiderview Mobile — Production R8 / ProGuard Hardening Rules
# Preserves Capacitor JS-to-Native reflection bridges, custom native plugins,
# Play Integrity IPC, WebView interfaces, and Play Console crash line numbers,
# while allowing R8 to obfuscate & inline internal anti-tamper security helpers.
# ==============================================================================

# Preserve stack trace line numbers & annotations for Play Console / telemetry de-obfuscation
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions
-renamesourcefileattribute SourceFile

# 1. Preserve Insiderview native Activity, FileProvider & ONLY public Capacitor plugin entrypoints
#    (internal anti-tamper, root/Frida, updater cert-pinning & vault helpers remain R8-obfuscated!)
-keep class com.insiderview.mobile.MainActivity { *; }
-keep class com.insiderview.mobile.UpdateFileProvider { *; }
-keep class com.insiderview.mobile.ChartShareFileProvider { *; }
-keep class com.insiderview.mobile.InsiderviewNativePlugin {
    public <init>(...);
    public void load();
    protected void handleOnDestroy();
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep class com.insiderview.mobile.** {
    @com.getcapacitor.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# 2. Preserve Capacitor core, bridge, plugin annotations & official Capacitor plugins
-keep @com.getcapacitor.annotation.CapacitorPlugin class * {
    public <init>(...);
    public void load();
    protected void handleOnDestroy();
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep @com.getcapacitor.NativePlugin class * {
    public <init>(...);
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class * extends com.getcapacitor.Plugin {
    public <init>(...);
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# 3. Preserve WebView JavaScript interfaces & AndroidX Webkit
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class androidx.webkit.** { *; }
-dontwarn androidx.webkit.**

# 4. Preserve Cordova compatibility layer bundled inside Capacitor Android
-keep class org.apache.cordova.** { *; }
-dontwarn org.apache.cordova.**

# 5. Preserve Firebase Messaging & Google Play Integrity IPC / Dialog hooks
-keep class com.google.firebase.messaging.** { *; }
-keep class com.google.android.play.core.common.PlayCoreDialogWrapperActivity { *; }
-keep class com.google.android.play.core.integrity.** { *; }
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
-dontwarn com.google.android.play.core.**

# 6. Strip verbose debug/verbose log calls in release builds while keeping warn/error
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
