package io.aeven.recorder

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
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

/** Records the microphone: it reaches JavaScript as 16 kHz mono 16-bit parts of a tenth of a second, and goes to one AAC file. */
class RecorderModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var microphone: AudioRecord? = null
  @Volatile private var reader: Thread? = null
  /** Guards the file against the reader thread. */
  private val lock = Any()
  private var file: SoundFile? = null
  private var task: Int? = null

  private val context: Context get() = appContext.reactContext ?: throw CodedException("The app is not running")

  override fun definition() = ModuleDefinition {
    Name("AevenRecorder")
    Events("sound")

    /** Record the microphone, whose permission must be granted. */
    AsyncFunction("openMicrophone") { promise: Promise ->
      RecorderService.start(context) { failure ->
        runCatching { if (failure != null) throw failure; listen(); stayAwake() }
          .onSuccess { promise.resolve(null) }.onFailure { promise.reject("ERR_MICROPHONE", it.message, it) }
      }
    }.runOnQueue(Queues.MAIN)

    /** Stop recording and end the service. */
    Function("close") {
      main.post { release() }
      Unit
    }

    /** Write the sound to a file from now on. */
    AsyncFunction("startFile") { bits: Int ->
      synchronized(lock) { file = SoundFile(File.createTempFile("recording", ".m4a", context.cacheDir), RATE, bits) }
    }

    /** Finish the file: its address and size. */
    AsyncFunction("stopFile") {
      val done = synchronized(lock) { file.also { file = null } } ?: return@AsyncFunction null
      done.close()
      mapOf("uri" to "file://${done.file.path}", "size" to done.file.length().toDouble())
    }

    OnDestroy { main.post { release() } }
  }

  @SuppressLint("MissingPermission")
  private fun listen() {
    if (microphone != null) return
    val record = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, PART * 2 * 10)
    microphone = record.begin()
    read()
  }

  private fun AudioRecord.begin(): AudioRecord {
    if (state != AudioRecord.STATE_INITIALIZED) { release(); throw CodedException("The sound source could not be opened") }
    startRecording()
    return this
  }

  private fun read() {
    if (reader != null) return
    reader = thread(name = "recorder") {
      val sound = ShortArray(PART)
      while (true) {
        val source = microphone ?: break
        val count = runCatching { source.read(sound, 0, PART) }.getOrDefault(-1)
        if (count <= 0) { Thread.sleep(20); continue }
        tell(sound, count)
        synchronized(lock) { file?.write(sound, count) }
      }
      reader = null
    }
  }

  private fun tell(sound: ShortArray, count: Int) {
    val data = ByteBuffer.allocateDirect(count * 2).order(ByteOrder.nativeOrder())
    data.asShortBuffer().put(sound, 0, count)
    sendEvent("sound", mapOf("data" to NativeArrayBuffer(data)))
  }

  private fun release() {
    val record = microphone.also { microphone = null }
    if (record != null) { runCatching { record.stop() }; main.postDelayed({ record.release() }, 300) }
    RecorderService.stop(appContext.reactContext ?: return)
    task?.let { HeadlessJsTaskContext.getInstance(appContext.reactContext as ReactContext).finishTask(it) }
    task = null
  }

  /** React Native stops its timers once the app is not in front, and with them reconnecting; a background task keeps them. */
  private fun stayAwake() {
    if (task == null) task = HeadlessJsTaskContext.getInstance(context as ReactContext).startTask(HeadlessJsTaskConfig("AevenRecording", Arguments.createMap(), 0, true))
  }
}
