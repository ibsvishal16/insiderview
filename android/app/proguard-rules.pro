# ==============================================================================
# Insiderview Mobile — Production R8 / ProGuard Hardening Rules
# Preserves Capacitor JS-to-Native reflection bridges, custom native plugins,
# WebView interfaces, and Play Console crash de-obfuscation line numbers.
# ==============================================================================

# Preserve stack trace line numbers & annotations for Play Console / telemetry de-obfuscation
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions
-renamesourcefileattribute SourceFile

# 1. Preserve Insiderview native Activity & custom Capacitor plugins
-keep class com.insiderview.mobile.MainActivity { *; }
-keep class com.insiderview.mobile.InsiderviewNativePlugin { *; }
-keep class com.insiderview.mobile.UpdateFileProvider { *; }
-keep class com.insiderview.mobile.** {
    @com.getcapacitor.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# 2. Preserve Capacitor core, bridge, plugin annotations & all official plugins
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep @com.getcapacitor.NativePlugin class * { *; }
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

# 5. Preserve Firebase Messaging / Google Play Services hooks when google-services.json is enabled
-keep class com.google.firebase.messaging.** { *; }
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**

# 6. Strip verbose debug/verbose log calls in release builds while keeping warn/error
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
