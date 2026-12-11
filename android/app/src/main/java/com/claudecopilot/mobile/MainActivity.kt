package com.claudecopilot.mobile

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader

/**
 * 整个 APP 就是一个全屏 WebView，加载 web/index.html。
 *
 * - 页面通过 WebViewAssetLoader 以 https://appassets.androidplatform.net/assets/ 提供，
 *   而不是 file://，这样 localStorage、fetch 等和在浏览器里表现一致。
 * - 系统栏、刘海、软键盘占用的区域用 padding 让出来，输入框不会被键盘挡住。
 * - 返回键先在页面内后退（对话 → 会话列表），退到头才退出 APP。
 * - SSH 由原生层 SshBridge（JSch）完成，以 window.CCMNative 暴露给页面；页面本身不联网。
 */
class MainActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var ssh: SshBridge
    private lateinit var root: FrameLayout

    private val startUrl: String
        get() = BuildConfig.DEV_URL.ifEmpty { "https://$ASSET_HOST/assets/index.html" }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 上次选的主题（深色 / 浅色纸张），启动时就用上，避免先闪一下别的底色
        val light = getSharedPreferences(UI_PREFS, MODE_PRIVATE).getBoolean("light", false)
        applySystemBars(light)

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(bgOf(light))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            // 没有 WebChromeClient 时 confirm()/alert() 会被静默吞掉（断开连接、绕过权限都要确认）
            webChromeClient = WebChromeClient()
            ssh = SshBridge(this@MainActivity, this)
            addJavascriptInterface(ssh, "CCMNative")
            addJavascriptInterface(UiBridge(), "CCMUi")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val url = request.url
                    val origin = "${url.scheme}://${url.authority}"
                    // 自己的页面（打包的或 devUrl 指向的）留在 WebView 里，其余外链交给浏览器
                    if (url.host == ASSET_HOST || startUrl.startsWith(origin)) return false
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    } catch (_: ActivityNotFoundException) {
                        // 没有能打开的应用就忽略
                    }
                    return true
                }
            }
        }

        // WebView 本身不认 padding，所以套一层容器，由容器让出系统栏和键盘的位置
        root = FrameLayout(this).apply {
            setBackgroundColor(bgOf(light))
            addView(
                webView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT,
                ),
            )
        }
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            },
        )

        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(startUrl)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        ssh.close()
        (webView.parent as? FrameLayout)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    /** targetSdk 35 起系统强制全面屏绘制；系统栏透明，图标颜色跟随主题。 */
    private fun applySystemBars(light: Boolean) {
        val style = if (light) {
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        } else {
            SystemBarStyle.dark(Color.TRANSPARENT)
        }
        enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
    }

    /** 页面切换主题时调用：系统栏图标、让出系统栏那一圈的底色跟着变。 */
    inner class UiBridge {
        @JavascriptInterface
        fun setTheme(light: Boolean) {
            runOnUiThread {
                getSharedPreferences(UI_PREFS, MODE_PRIVATE).edit().putBoolean("light", light).apply()
                applySystemBars(light)
                root.setBackgroundColor(bgOf(light))
                webView.setBackgroundColor(bgOf(light))
            }
        }
    }

    private companion object {
        const val ASSET_HOST = WebViewAssetLoader.DEFAULT_DOMAIN
        const val UI_PREFS = "ui"
        fun bgOf(light: Boolean): Int = Color.parseColor(if (light) "#F5F0E4" else "#111214")
    }
}
