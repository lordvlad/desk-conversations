package com.github.lordvlad.deskconversations.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.github.lordvlad.deskconversations.MainActivity
import com.github.lordvlad.deskconversations.R
import com.github.lordvlad.deskconversations.logic.ForegroundMode
import com.github.lordvlad.deskconversations.logic.ForegroundTypes
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Keeps the process (and the WebView's microphone capture / the native recognizers) alive with the screen off: a
 * foreground service of type microphone and/or mediaProjection with a persistent notification and a partial wake
 * lock. The plugins talk to it through [Controller]; the user stops it from the notification's Stop action.
 */
class ForegroundAudioService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            Controller.stopRequested.forEach { it() }
            stopSelf()
            return START_NOT_STICKY
        }
        val mode = ForegroundMode.parse(intent?.getStringExtra(EXTRA_MODE)) ?: ForegroundMode.MIC
        val title = intent?.getStringExtra(EXTRA_TITLE)
        val text = intent?.getStringExtra(EXTRA_TEXT)
        val stopLabel = intent?.getStringExtra(EXTRA_STOP_LABEL)
        ensureChannel()
        val notification = buildNotification(mode, title, text, stopLabel)
        try {
            val type = ForegroundTypes.forMode(mode, Build.VERSION.SDK_INT)
            if (type == null) startForeground(NOTIFICATION_ID, notification)
            else ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, if (type == ForegroundTypes.TYPE_MANIFEST) ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST else type)
        } catch (e: Exception) {
            // e.g. ForegroundServiceStartNotAllowedException / SecurityException when RECORD_AUDIO is missing
            Controller.startFailed(e)
            stopSelf()
            return START_NOT_STICKY
        }
        acquireWakeLock()
        Controller.started(mode)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
        Controller.stopped()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "deskconversations:capture").apply {
            setReferenceCounted(false)
            acquire(12 * 60 * 60 * 1000L) // a long lecture day; the service re-acquires on each start
        }
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, getString(R.string.fgs_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
            description = getString(R.string.fgs_channel_description)
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(mode: ForegroundMode, title: String?, text: String?, stopLabel: String?): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, ForegroundAudioService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val playbackOnly = mode == ForegroundMode.PLAYBACK
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher_foreground)
            .setContentTitle(title ?: getString(if (playbackOnly) R.string.fgs_title_playback else R.string.fgs_title))
            .setContentText(text ?: getString(if (playbackOnly) R.string.fgs_text_playback else R.string.fgs_text))
            .setContentIntent(open)
            .addAction(0, stopLabel ?: getString(R.string.fgs_action_stop), stop)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    /** Process-wide handle used by the plugins (there is exactly one service instance). */
    object Controller {
        @Volatile private var pending: CompletableFuture<ForegroundMode>? = null
        @Volatile var currentMode: ForegroundMode? = null
            private set
        val running: Boolean get() = currentMode != null
        val stopRequested = CopyOnWriteArraySet<() -> Unit>()

        /** Starts (or updates) the service; completes once `startForeground` succeeded. */
        fun start(ctx: Context, mode: ForegroundMode, title: String?, text: String?, stopLabel: String?): CompletableFuture<ForegroundMode> {
            val f = CompletableFuture<ForegroundMode>()
            pending = f
            val intent = Intent(ctx, ForegroundAudioService::class.java)
                .putExtra(EXTRA_MODE, mode.wire).putExtra(EXTRA_TITLE, title).putExtra(EXTRA_TEXT, text).putExtra(EXTRA_STOP_LABEL, stopLabel)
            try {
                androidx.core.content.ContextCompat.startForegroundService(ctx, intent)
            } catch (e: Exception) {
                pending = null
                f.completeExceptionally(e)
            }
            return f
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, ForegroundAudioService::class.java))
        }

        internal fun started(mode: ForegroundMode) {
            currentMode = mode
            pending?.complete(mode)
            pending = null
        }

        internal fun startFailed(e: Throwable) {
            pending?.completeExceptionally(e)
            pending = null
        }

        internal fun stopped() {
            currentMode = null
        }
    }

    companion object {
        const val ACTION_STOP = "com.github.lordvlad.deskconversations.action.STOP_CAPTURE"
        const val EXTRA_MODE = "mode"
        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"
        const val EXTRA_STOP_LABEL = "stopLabel"
        private const val CHANNEL_ID = "capture"
        private const val NOTIFICATION_ID = 4711
    }
}
