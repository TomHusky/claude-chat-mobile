package com.claudecopilot.mobile

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import com.jcraft.jsch.UIKeyboardInteractive
import com.jcraft.jsch.UserInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * 页面里的 SSH 层（JSch）。页面调用 window.CCMNative.call(json)，结果和进程输出通过
 * window.__ccmNative(json) 推回页面（多条消息合并成数组一次推，减少 evaluateJavascript 次数）。
 *
 * 操作（与 web/native.js、dev/server.js 一致）：
 *   connect {host, port, user, password, privateKey, passphrase} → {hostKey}
 *   exec {cmd} → {code, stdout, stderr}
 *   spawn {cmd} → {ch}；之后推 {ch, type: line|stderr|exit, data|code}
 *   write {ch, data} / kill {ch} / disconnect / forgetHost {host, port}
 *   连接断开时推 {type: disconnected, error}
 *
 * 主机指纹：第一次连接时记下（SharedPreferences），之后指纹不一致就拒绝连接。
 *
 * 连接期间开着 KeepAliveService（前台服务），APP 在后台时进程不被冻结、连接不断。
 */
class SshBridge(
    private val context: Context,
    private val webView: WebView,
    private val onConnected: () -> Unit = {},
) {

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private val writer = Executors.newSingleThreadExecutor() // stdin 写入必须保持顺序
    private val hostKeys = context.getSharedPreferences("ssh_host_keys", Context.MODE_PRIVATE)
    private val channels = ConcurrentHashMap<Int, Proc>()
    private val chSeq = AtomicInteger()

    @Volatile private var session: Session? = null
    @Volatile private var closed = false
    @Volatile private var label = ""

    private class Proc(val channel: ChannelExec, val stdin: OutputStream)

    // ---------------------------------------------------------------- 入口

    @JavascriptInterface
    fun call(json: String) {
        val msg = try {
            JSONObject(json)
        } catch (e: Exception) {
            return
        }
        val op = msg.optString("op")
        val exec = if (op == "write" || op == "kill") writer else io
        exec.execute {
            try {
                handle(op, msg)
            } catch (e: Exception) {
                if (msg.has("id")) send(JSONObject().put("id", msg.getInt("id")).put("ok", false).put("error", friendly(e)))
            }
        }
    }

    private fun handle(op: String, msg: JSONObject) {
        val id = msg.optInt("id")
        when (op) {
            "connect" -> {
                val key = connect(msg)
                send(JSONObject().put("id", id).put("ok", true).put("hostKey", key))
            }
            "disconnect" -> {
                closeSession()
                KeepAliveService.stop(context)
                send(JSONObject().put("id", id).put("ok", true))
            }
            "forgetHost" -> {
                hostKeys.edit().remove(hostId(msg.getString("host").trim(), msg.optInt("port", 22))).apply()
                send(JSONObject().put("id", id).put("ok", true))
            }
            "exec" -> send(exec(msg.getString("cmd")).put("id", id).put("ok", true))
            "spawn" -> {
                val ch = spawn(msg.getString("cmd"))
                send(JSONObject().put("id", id).put("ok", true).put("ch", ch))
            }
            "write" -> channels[msg.getInt("ch")]?.let {
                it.stdin.write(msg.getString("data").toByteArray(Charsets.UTF_8))
                it.stdin.flush()
            }
            "kill" -> channels.remove(msg.getInt("ch"))?.channel?.disconnect()
            else -> send(JSONObject().put("id", id).put("ok", false).put("error", "未知操作 $op"))
        }
    }

    // ---------------------------------------------------------------- SSH

    private fun hostId(host: String, port: Int) = if (port == 22) host else "[$host]:$port"

    private fun connect(msg: JSONObject): String {
        closeSession()
        val host = msg.getString("host").trim()
        val port = msg.optInt("port", 22)
        val user = msg.getString("user").trim()
        val password = msg.optString("password", "")
        val privateKey = msg.optString("privateKey", "").trim()
        val passphrase = msg.optString("passphrase", "")
        val id = hostId(host, port)

        val jsch = JSch()
        if (privateKey.isNotEmpty()) {
            jsch.addIdentity("key", privateKey.toByteArray(Charsets.UTF_8), null, if (passphrase.isEmpty()) null else passphrase.toByteArray(Charsets.UTF_8))
        }
        val known = hostKeys.getString(id, null)
        if (known != null) {
            val b64 = known.substringAfter(' ')
            jsch.hostKeyRepository.add(HostKey(id, Base64.decode(b64, Base64.DEFAULT)), null)
        }
        val s = jsch.getSession(user, host, port)
        if (password.isNotEmpty() && privateKey.isEmpty()) {
            s.setPassword(password)
            s.userInfo = PasswordInfo(password) // macOS 等默认走 keyboard-interactive 问密码
        }
        s.setConfig("StrictHostKeyChecking", if (known != null) "yes" else "no")
        s.setConfig("PreferredAuthentications", "publickey,keyboard-interactive,password")
        s.serverAliveInterval = 15_000
        s.serverAliveCountMax = 3
        s.connect(15_000)
        val hk = s.hostKey
        if (known == null) hostKeys.edit().putString(id, "${hk.type} ${hk.key}").apply()
        session = s
        closed = false
        label = "$user@$host"
        KeepAliveService.start(context, "已连接 $label")
        main.post { onConnected() }
        watch(s)
        return "${hk.type} ${hk.getFingerPrint(jsch)}"
    }

    /** 连接断了（网络切换、VPN 断开、服务器重启）：通知页面，页面会自动重连。 */
    private fun watch(s: Session) {
        io.execute {
            while (session === s && !closed) {
                if (!s.isConnected) {
                    session = null
                    killAll()
                    // 前台服务先留着：页面会自动重连，重连成功后更新通知文字
                    KeepAliveService.start(context, "连接中断，正在重连 $label…")
                    send(JSONObject().put("type", "disconnected").put("error", "SSH 连接已断开"))
                    return@execute
                }
                Thread.sleep(2000)
            }
        }
    }

    private fun exec(cmd: String): JSONObject {
        val s = session ?: throw IllegalStateException("还没有连接远端")
        val ch = s.openChannel("exec") as ChannelExec
        ch.setCommand(cmd)
        ch.setInputStream(null)
        val stdout = ch.getInputStream()
        val stderr = ch.getErrStream()
        ch.connect(15_000)
        val err = io.submit<ByteArray> { stderr.readBytes() } // 两个流同时读，免得一边写满卡住另一边
        val out = stdout.readBytes()
        val errBytes = err.get()
        while (!ch.isClosed) Thread.sleep(20)
        val code = ch.exitStatus
        ch.disconnect()
        return JSONObject()
            .put("code", code)
            .put("stdout", String(out, Charsets.UTF_8))
            .put("stderr", String(errBytes, Charsets.UTF_8))
    }

    private fun spawn(cmd: String): Int {
        val s = session ?: throw IllegalStateException("还没有连接远端")
        val ch = s.openChannel("exec") as ChannelExec
        ch.setCommand(cmd)
        val stdout = ch.getInputStream()
        val stderr = ch.getErrStream()
        val stdin = ch.getOutputStream()
        ch.connect(15_000)
        val id = chSeq.incrementAndGet()
        channels[id] = Proc(ch, stdin)
        io.execute { pump(id, stderr, "stderr") }
        io.execute {
            pump(id, stdout, "line")
            while (!ch.isClosed && ch.isConnected) Thread.sleep(50)
            channels.remove(id)
            send(JSONObject().put("ch", id).put("type", "exit").put("code", ch.exitStatus))
        }
        return id
    }

    private fun pump(id: Int, input: InputStream, type: String) {
        try {
            BufferedReader(InputStreamReader(input, Charsets.UTF_8)).use { r ->
                while (true) {
                    val line = r.readLine() ?: break
                    send(JSONObject().put("ch", id).put("type", type).put("data", line))
                }
            }
        } catch (_: Exception) {
            // 通道被关掉时读会抛异常，按结束处理
        }
    }

    private fun killAll() {
        for (p in channels.values) {
            try {
                p.channel.disconnect()
            } catch (_: Exception) {
            }
        }
        channels.clear()
    }

    private fun closeSession() {
        val s = session
        session = null
        killAll()
        try {
            s?.disconnect()
        } catch (_: Exception) {
        }
    }

    fun close() {
        closed = true
        closeSession()
        KeepAliveService.stop(context)
        io.shutdownNow()
        writer.shutdownNow()
    }

    // ---------------------------------------------------------------- 推回页面（合并批量）

    private val outbox = ArrayList<JSONObject>()
    private var flushScheduled = false

    private fun send(msg: JSONObject) {
        synchronized(outbox) {
            outbox.add(msg)
            if (flushScheduled) return
            flushScheduled = true
        }
        main.postDelayed({ flush() }, 16)
    }

    private fun flush() {
        val batch: JSONArray
        synchronized(outbox) {
            batch = JSONArray(outbox)
            outbox.clear()
            flushScheduled = false
        }
        if (batch.length() == 0) return
        webView.evaluateJavascript("window.__ccmNative&&window.__ccmNative(${JSONObject.quote(batch.toString())})", null)
    }

    // ---------------------------------------------------------------- 错误说人话

    private fun friendly(e: Throwable): String {
        val cause = generateSequence(e) { it.cause }.toList()
        val msg = cause.mapNotNull { it.message }.joinToString(" ")
        return when {
            cause.any { it is UnknownHostException } -> "找不到这个主机，请检查地址"
            cause.any { it is ConnectException } -> "连不上主机，请检查地址、端口、网络或 VPN"
            cause.any { it is SocketTimeoutException } || msg.contains("timeout", true) -> "连接超时，请检查网络或 VPN"
            msg.contains("HostKey has been changed", true) || msg.contains("reject HostKey", true) ->
                "远端主机指纹变了（可能是服务器重装，也可能被冒充）"
            msg.contains("Auth fail", true) || msg.contains("Auth cancel", true) || msg.contains("USERAUTH fail", true) ->
                "SSH 登录失败：用户名、密码或私钥不对"
            msg.contains("invalid privatekey", true) -> "私钥格式不对，或者口令不对"
            else -> e.message ?: e.toString()
        }
    }

    /** 密码登录：keyboard-interactive 的每个提问都回答密码。 */
    private class PasswordInfo(private val pw: String) : UserInfo, UIKeyboardInteractive {
        override fun getPassphrase(): String? = null
        override fun getPassword(): String = pw
        override fun promptPassword(message: String?): Boolean = true
        override fun promptPassphrase(message: String?): Boolean = false
        override fun promptYesNo(message: String?): Boolean = false
        override fun showMessage(message: String?) {}
        override fun promptKeyboardInteractive(
            destination: String?,
            name: String?,
            instruction: String?,
            prompt: Array<out String>?,
            echo: BooleanArray?,
        ): Array<String>? = prompt?.map { pw }?.toTypedArray()
    }
}
