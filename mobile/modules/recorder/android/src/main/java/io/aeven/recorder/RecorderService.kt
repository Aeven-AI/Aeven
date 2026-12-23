package io.aeven.recorder

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Keeps the app recording while another app is in front or the screen is off; Android asks for the notice it shows. */
class RecorderService : Service() {
  /** Keeps the processor on with the screen off: transcribing needs it, not only the microphone. */
  private val awake by lazy { getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aeven:recorder").apply { setReferenceCounted(false) } }

  override fun onDestroy() {
    if (awake.isHeld) awake.release()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  @SuppressLint("WakelockTimeout")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notices = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) notices.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.recorder_channel), NotificationManager.IMPORTANCE_LOW))
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE) }
    val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.recorder_microphone)
      .setContentTitle(getString(R.string.recorder_running)).setContentIntent(open).setOngoing(true).build()
    val system = intent?.getBooleanExtra(SYSTEM, false) == true
    val kind = if (Build.VERSION.SDK_INT < 30) 0
      else ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or (if (system) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
    val failure = runCatching { ServiceCompat.startForeground(this, 1601, notice, kind) }.exceptionOrNull()
    started?.invoke(failure)
    started = null
    if (failure != null) stopSelf() else awake.acquire()
    return START_NOT_STICKY
  }

  companion object {
    private const val CHANNEL = "recorder"
    private const val SYSTEM = "system"
    private var started: ((Throwable?) -> Unit)? = null

    /** @param done called on the main thread once the service runs, with what kept it from running. */
    fun start(context: Context, system: Boolean, done: (Throwable?) -> Unit) {
      started = done
      runCatching { ContextCompat.startForegroundService(context, Intent(context, RecorderService::class.java).putExtra(SYSTEM, system)) }
        .onFailure { started = null; done(it) }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, RecorderService::class.java))
    }
  }
}
