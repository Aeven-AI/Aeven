package io.aeven.whisper

import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher

/** A WAV file's header, whose length is that of 22 samples. */
private const val HEADER = 22

/** Whisper on the phone, with the desktop's model and settings. Everything but `cancel` runs one after another on a thread of its own. */
class WhisperModule : Module() {
  private val scope = CoroutineScope(Executors.newSingleThreadExecutor { Thread(it, "whisper") }.asCoroutineDispatcher())

  private external fun open(model: String, vad: String, threads: Int): Boolean
  private external fun shut()
  private external fun stop()
  private external fun recognize(language: String, sound: ShortArray, from: Int): ByteArray

  override fun definition() = ModuleDefinition {
    Name("AevenWhisper")

    /** Whether this phone can run the recognizer. */
    Constant("available") { AVAILABLE }

    /** Load the model; it stays in memory until `unload`. */
    AsyncFunction("load") { model: String, vad: String ->
      if (!open(model.removePrefix("file://"), vad.removePrefix("file://"), fastCores())) throw CodedException("The speech model could not be loaded")
    }.runOnQueue(scope)

    AsyncFunction("unload") { shut() }.runOnQueue(scope)

    /** Transcribe a 16 kHz mono 16-bit WAV in base64: the reply line of the desktop's worker. */
    AsyncFunction("transcribe") { language: String, wav: String ->
      val bytes = Base64.decode(wav, Base64.DEFAULT)
      val sound = ShortArray(bytes.size / 2).also { ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
      recognize(language, sound, HEADER).toString(Charsets.UTF_8)
    }.runOnQueue(scope)

    /** End the transcription that is running. */
    Function("cancel") { stop() }

    AsyncFunction("sha256") { path: String ->
      val digest = MessageDigest.getInstance("SHA-256")
      File(path.removePrefix("file://")).inputStream().use { input ->
        val part = ByteArray(1 shl 20)
        while (true) { val count = input.read(part); if (count < 0) break; digest.update(part, 0, count) }
      }
      digest.digest().joinToString("") { "%02x".format(it) }
    }.runOnQueue(scope)

    OnDestroy { stop() }
  }

  /** Every thread waits for the slowest one, so the small cores would only hold up the others. */
  private fun fastCores(): Int {
    val speeds = (0 until Runtime.getRuntime().availableProcessors()).map { core ->
      runCatching { File("/sys/devices/system/cpu/cpu$core/cpufreq/cpuinfo_max_freq").readText().trim().toInt() }.getOrDefault(0)
    }
    val slowest = speeds.min()
    val fast = speeds.count { it > slowest }
    return (if (fast == 0) speeds.size else fast).coerceIn(2, 6)
  }

  private companion object { val AVAILABLE = runCatching { System.loadLibrary("aeven-whisper") }.isSuccess }
}
