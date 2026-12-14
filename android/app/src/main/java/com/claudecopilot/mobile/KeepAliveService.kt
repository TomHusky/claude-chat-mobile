package com.claudecopilot.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * 连接期间的前台服务：APP 切到后台 / 锁屏后系统不冻结进程、不断网，
 * SSH 连接和远端正在回复的 claude 都能继续跑。
 *
 * - 常驻通知显示连接状态（「已连接 user@host · 2 个会话回复中」），点一下回到 APP。
 * - 持有 PARTIAL_WAKE_LOCK（CPU 不睡）和 WifiLock（Wi-Fi 不降速 / 不断开）。
 * - 主动断开连接或退出 APP 时停止。
 */
class KeepAliveService : Service() {

    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val text = intent?.getStringExtra(EXTRA_TEXT) ?: "已连接"
        val n = buildNotification(this, text)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(ID, n)
        }
        acquireLocks()
        return START_NOT_STICKY // 进程被杀后不自动拉起：密码在页面里，拉起来也连不上
    }

    @Suppress("DEPRECATION")
    private fun acquireLocks() {
        if (wake == null) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ClaudeCopilot:ssh").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        if (wifi == null) {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "ClaudeCopilot:ssh").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    override fun onDestroy() {
        running = false
        wake?.takeIf { it.isHeld }?.release()
        wifi?.takeIf { it.isHeld }?.release()
        wake = null
        wifi = null
        super.onDestroy()
    }

    companion object {
        private const val ID = 1
        private const val CHANNEL = "connection"
        const val CHANNEL_ALERT = "alert"
        private const val EXTRA_TEXT = "text"

        @Volatile var running = false
            private set

        /** 开始或更新常驻通知的文字。 */
        fun start(ctx: Context, text: String) {
            ensureChannels(ctx)
            if (running) {
                // 已在运行：直接换通知文字，不再 startForegroundService（APP 在后台时 Android 12+ 不允许）
                ctx.getSystemService(NotificationManager::class.java).notify(ID, buildNotification(ctx, text))
                return
            }
            val i = Intent(ctx, KeepAliveService::class.java).putExtra(EXTRA_TEXT, text)
            try {
                ctx.startForegroundService(i)
                running = true
            } catch (_: Exception) {
                // Android 12+ 在后台不允许新起前台服务；等回到前台、下次连接时再起
            }
        }

        fun stop(ctx: Context) {
            running = false
            ctx.stopService(Intent(ctx, KeepAliveService::class.java))
        }

        fun ensureChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL, "连接状态", NotificationManager.IMPORTANCE_LOW).apply {
                        description = "保持与远端的 SSH 连接，APP 在后台时 claude 也能继续回复"
                        setShowBadge(false)
                    },
                )
            }
            if (nm.getNotificationChannel(CHANNEL_ALERT) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ALERT, "等你处理", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "APP 在后台时，claude 请求授权或回复完成的提醒"
                    },
                )
            }
        }

        fun openAppIntent(ctx: Context): PendingIntent = PendingIntent.getActivity(
            ctx,
            0,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        private fun buildNotification(ctx: Context, text: String): Notification =
            Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_connected)
                .setContentTitle("ClaudeCopilot")
                .setContentText(text)
                .setContentIntent(openAppIntent(ctx))
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build()
    }
}
