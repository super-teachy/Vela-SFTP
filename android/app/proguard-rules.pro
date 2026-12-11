# Keep Capacitor plugins, @PluginMethod, @PermissionCallback, and @ActivityCallback entry points
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Keep JSch JCE/cipher/key-exchange classes loaded dynamically via Class.forName
-keep class com.jcraft.jsch.jce.** { <init>(); }
-keep class com.jcraft.jsch.UserAuth* { <init>(); }
-keep class com.jcraft.jsch.KeyExchange* { <init>(); }
-dontwarn com.jcraft.jsch.**

# Keep Apache MINA SSHD factories & suppress optional JDK desktop/JMX warnings
-keep class org.apache.sshd.common.io.nio2.Nio2ServiceFactoryFactory { <init>(); }
-dontwarn org.apache.sshd.**
-dontwarn org.slf4j.**
-dontwarn javax.management.**
-dontwarn javax.naming.**
