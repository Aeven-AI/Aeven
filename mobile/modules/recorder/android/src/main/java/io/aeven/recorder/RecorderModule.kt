package io.aeven.recorder

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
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
private const val TAG = "AevenRecorder"

/** Records the microphone: it reaches JavaScript as 16 kHz mono 16-bit parts of a tenth of a second, and goes to one AAC file. */
class RecorderModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var microphone: AudioRecord? = null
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

    /** Write the sound to a file from now on: its address, ending in `.aac`. */
    AsyncFunction("startFile") { bits: Int, address: String ->
      synchronized(lock) { file = SoundFile(fileOf(address), RATE, bits) }
    }

    /** End the file and make the M4A file: its address, size and seconds. */
    AsyncFunction("stopFile") {
      val done = synchronized(lock) { file.also { file = null } } ?: return@AsyncFunction null
      // What was written until a failure can still be read.
      runCatching { done.close() }.onFailure { Log.w(TAG, "The sound file did not end as it should", it) }
      finish(done.file)
    }

    /** Make the M4A file from one an earlier run of the app left behind. */
    AsyncFunction("finishFile") { address: String -> finish(fileOf(address)) }

    OnDestroy { main.post { release() } }
  }

  private fun fileOf(address: String) = File(requireNotNull(Uri.parse(address).path))

  private fun finish(sound: File): Map<String, Any>? = finishSound(sound, RATE)?.let { (file, seconds) ->
    mapOf("uri" to "file://${file.path}", "size" to file.length().toDouble(), "seconds" to seconds)
  }

  @SuppressLint("MissingPermission")
  private fun listen() {
    if (microphone != null) return
    val record = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, PART * 2 * 10)
    microphone = record.begin()
    read(record)
  }

  private fun AudioRecord.begin(): AudioRecord {
    if (state != AudioRecord.STATE_INITIALIZED) { release(); throw CodedException("The sound source could not be opened") }
    startRecording()
    return this
  }

  /** Each recording has a thread of its own, which lets go of the microphone once it no longer reads it. */
  private fun read(record: AudioRecord) {
    thread(name = "recorder") {
      val sound = ShortArray(PART)
      while (microphone === record) {
        val count = runCatching { record.read(sound, 0, PART) }.getOrDefault(-1)
        if (count <= 0) { Thread.sleep(20); continue }
        tell(sound, count)
        // A full disk ends neither the app nor the transcript.
        synchronized(lock) { runCatching { file?.write(sound, count) }.onFailure { Log.w(TAG, "A part of the sound was not written", it) } }
      }
      record.release()
    }
  }

  private fun tell(sound: ShortArray, count: Int) {
    val data = ByteBuffer.allocateDirect(count * 2).order(ByteOrder.nativeOrder())
    data.asShortBuffer().put(sound, 0, count)
    sendEvent("sound", mapOf("data" to NativeArrayBuffer(data)))
  }

  private fun release() {
    val record = microphone.also { microphone = null }
    // Ends a read under way; the thread that reads may have released it already.
    runCatching { record?.stop() }
    RecorderService.stop(appContext.reactContext ?: return)
    task?.let { HeadlessJsTaskContext.getInstance(appContext.reactContext as ReactContext).finishTask(it) }
    task = null
  }

  /** React Native stops its timers once the app is not in front, and with them reconnecting; a background task keeps them. */
  private fun stayAwake() {
    if (task == null) task = HeadlessJsTaskContext.getInstance(context as ReactContext).startTask(HeadlessJsTaskConfig("AevenRecording", Arguments.createMap(), 0, true))
  }
}
