import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.claudecopilot.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.claudecopilot.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        // 留空：加载打包进 APK 的页面（web/index.html）。
        // 调试时可用 ./gradlew assembleDebug -PdevUrl=http://电脑IP:5173/
        // 让 APP 直接加载电脑上的页面，改页面后在 APP 里重进即可，不用重新打包。
        val devUrl = (project.findProperty("devUrl") as String?).orEmpty()
        buildConfigField("String", "DEV_URL", "\"$devUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    sourceSets {
        getByName("main") {
            // 页面只维护一份：直接把仓库里的 web/ 作为 assets 打进 APK
            assets.srcDirs("../../web")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // 自用侧载：release 先用 debug 证书签名，装手机不用另配签名。
            // 要上架或长期分发时换成自己的 keystore。
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    // SSH：维护中的 JSch 分支（支持新版 OpenSSH 的密钥与算法）
    implementation("com.github.mwiede:jsch:0.2.20")
}
