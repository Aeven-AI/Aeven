package io.aeven.recorder

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.jni.NativeArrayBuffer
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread

private const val RATE = 16_000
/** A tenth of a second. */
private const val PART = RATE / 10
private const val CONSENT = 1601
private const val MICROPHONE = "me"
private const val SYSTEM = "them"

/**
 * Records the microphone and, with the system's consent, the sound other apps play: each reaches JavaScript as 16 kHz
 * mono 16-bit parts of a tenth of a second, and both mixed go to one AAC file. Android gives no app the sound of calls.
 */
class RecorderModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var asking: Promise? = null
  private var projection: MediaProjection? = null
  @Volatile private var microphone: AudioRecord? = null
  @Volatile private var system: AudioRecord? = null
  @Volatile private var reader: Thread? = null
  /** Guards the file against the reader thread. */
  private val lock = Any()
  private var file: SoundFile? = null
  private var task: Int? = null

  private val context: Context get() = appContext.reactContext ?: throw CodedException("The app is not running")

  override fun definition() = ModuleDefinition {
    Name("AevenRecorder")
    Events("sound", "ended")

    /** Whether the phone can record other apps' sound. */
    Constant("recordsSystem") { Build.VERSION.SDK_INT >= 29 }

    /** Ask for other apps' sound and record it; false when the person declines. The microphone permission must be granted. */
    AsyncFunction("openSystem") { promise: Promise ->
      asking?.resolve(false)
      asking = promise
      val manager = context.getSystemService(MediaProjectionManager::class.java)
      // All apps, so the person is not asked to pick one.
      val consent = if (Build.VERSION.SDK_INT >= 34) manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else manager.createScreenCaptureIntent()
      appContext.throwingActivity.startActivityForResult(consent, CONSENT)
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, result ->
      val promise = asking
      if (result.requestCode == CONSENT && promise != null) {
        asking = null
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) promise.resolve(false) else openSystem(data, promise)
      }
    }

    /** Record the microphone, whose permission must be granted. */
    AsyncFunction("openMicrophone") { promise: Promise ->
      RecorderService.start(context, system != null) { failure ->
        runCatching { if (failure != null) throw failure; listen(); stayAwake() }
          .onSuccess { promise.resolve(null) }.onFailure { promise.reject("ERR_MICROPHONE", it.message, it) }
      }
    }.runOnQueue(Queues.MAIN)

    /** Stop recording one source; the last one ends the service. */
    Function("close") { source: String ->
      main.post { release(source) }
      Unit
    }

    /** Write the mixed sound to a file from now on. */
    AsyncFunction("startFile") { bits: Int ->
      synchronized(lock) { file = SoundFile(File.createTempFile("recording", ".m4a", context.cacheDir), RATE, bits) }
    }

    /** Finish the file: its address and size. */
    AsyncFunction("stopFile") {
      val done = synchronized(lock) { file.also { file = null } } ?: return@AsyncFunction null
      done.close()
      mapOf("uri" to "file://${done.file.path}", "size" to done.file.length().toDouble())
    }

    OnDestroy { main.post { release(MICROPHONE); release(SYSTEM) } }
  }

  private fun openSystem(consent: Intent, promise: Promise) {
    RecorderService.start(context, true) { failure ->
      runCatching {
        if (failure != null) throw failure
        val granted = context.getSystemService(MediaProjectionManager::class.java).getMediaProjection(Activity.RESULT_OK, consent) ?: throw CodedException("The system gave no sound to record")
        projection = granted
        granted.registerCallback(object : MediaProjection.Callback() {
          override fun onStop() { if (projection === granted) { release(SYSTEM); sendEvent("ended", mapOf("source" to SYSTEM)) } }
        }, main)
        capture(granted)
        stayAwake()
      }.onSuccess { promise.resolve(true) }.onFailure { release(SYSTEM); promise.reject("ERR_SYSTEM_SOUND", it.message, it) }
    }
  }

  @SuppressLint("MissingPermission", "NewApi")
  private fun capture(granted: MediaProjection) {
    val sounds = AudioPlaybackCaptureConfiguration.Builder(granted)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .excludeUid(context.applicationInfo.uid).build()
    system = AudioRecord.Builder().setAudioPlaybackCaptureConfig(sounds).setAudioFormat(FORMAT).setBufferSizeInBytes(PART * 2 * 10).build().begin()
    read()
  }

  @SuppressLint("MissingPermission")
  private fun listen() {
    if (microphone != null) return
    val record = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, PART * 2 * 10)
    // What the phone's speaker plays is recorded from the app that plays it.
    if (system != null && AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(record.audioSessionId)?.enabled = true
    microphone = record.begin()
    read()
  }

  private fun AudioRecord.begin(): AudioRecord {
    if (state != AudioRecord.STATE_INITIALIZED) { release(); throw CodedException("The sound source could not be opened") }
    startRecording()
    return this
  }

  /** One thread reads both: the microphone, or other apps' sound without it, sets the pace. */
  private fun read() {
    if (reader != null) return
    reader = thread(name = "recorder") {
      val mine = ShortArray(PART)
      val theirs = ShortArray(PART)
      while (true) {
        val first = microphone
        val second = system
        val lead = first ?: second ?: break
        val count = runCatching { lead.read(if (first != null) mine else theirs, 0, PART) }.getOrDefault(-1)
        if (count <= 0) { Thread.sleep(20); continue }
        if (first != null) {
          tell(MICROPHONE, mine, count)
          val got = if (second == null) 0 else runCatching { second.read(theirs, 0, count, AudioRecord.READ_NON_BLOCKING) }.getOrDefault(0).coerceAtLeast(0)
          theirs.fill(0, got, PART)
          if (second != null) tell(SYSTEM, theirs, count)
          if (got > 0) for (at in 0 until got) mine[at] = (mine[at] + theirs[at]).coerceIn(-32768, 32767).toShort()
        } else tell(SYSTEM, theirs, count)
        synchronized(lock) { file?.write(if (first != null) mine else theirs, count) }
      }
      reader = null
    }
  }

  private fun tell(source: String, sound: ShortArray, count: Int) {
    val data = ByteBuffer.allocateDirect(count * 2).order(ByteOrder.nativeOrder())
    data.asShortBuffer().put(sound, 0, count)
    sendEvent("sound", mapOf("source" to source, "data" to NativeArrayBuffer(data)))
  }

  private fun release(source: String) {
    val record = if (source == SYSTEM) system.also { system = null } else microphone.also { microphone = null }
    if (source == SYSTEM) { val granted = projection; projection = null; granted?.stop() }
    if (record != null) { runCatching { record.stop() }; main.postDelayed({ record.release() }, 300) }
    if (microphone != null || system != null) return
    RecorderService.stop(appContext.reactContext ?: return)
    task?.let { HeadlessJsTaskContext.getInstance(appContext.reactContext as ReactContext).finishTask(it) }
    task = null
  }

  /** React Native stops its timers once the app is not in front, and with them reconnecting; a background task keeps them. */
  private fun stayAwake() {
    if (task == null) task = HeadlessJsTaskContext.getInstance(context as ReactContext).startTask(HeadlessJsTaskConfig("AevenRecording", Arguments.createMap(), 0, true))
  }

  private companion object {
    val FORMAT: AudioFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
  }
}
