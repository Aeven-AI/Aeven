package io.aeven.recorder

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.DataInputStream
import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer

/** Samples in one AAC frame. */
private const val FRAME = 1024
/** Bytes of the ADTS header before each frame. */
private const val HEADER = 7
/** 16 kHz in AAC's table of rates. */
private const val RATE_INDEX = 8

/**
 * Writes 16 kHz 16-bit mono sound as AAC with an ADTS header before every frame, on the thread that reads the sound. Such
 * a file has no index: whatever part of it was written when the system ended the app can be read, see [finishSound].
 */
internal class SoundFile(val file: File, private val rate: Int, bits: Int) {
  private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
    configure(MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 1).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, bits)
    }, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    start()
  }
  private val out = FileOutputStream(file)
  private val info = MediaCodec.BufferInfo()
  private var written = 0L

  fun write(sound: ShortArray, count: Int) {
    var at = 0
    while (at < count) {
      val index = codec.dequeueInputBuffer(WAIT)
      if (index >= 0) {
        val room = codec.getInputBuffer(index)!!.asShortBuffer()
        val part = minOf(room.remaining(), count - at)
        room.put(sound, at, part)
        codec.queueInputBuffer(index, 0, part * 2, written * 1_000_000 / rate, 0)
        written += part
        at += part
      }
      drain(false)
    }
  }

  /** Write what the encoder still holds. */
  fun close() {
    try {
      var index = codec.dequeueInputBuffer(WAIT)
      while (index < 0) { drain(false); index = codec.dequeueInputBuffer(WAIT) }
      codec.queueInputBuffer(index, 0, 0, written * 1_000_000 / rate, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
      drain(true)
    } finally {
      codec.release()
      out.close()
    }
  }

  private fun drain(toEnd: Boolean) {
    while (true) {
      val index = codec.dequeueOutputBuffer(info, if (toEnd) WAIT else 0)
      if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) continue
      if (index < 0) { if (toEnd) continue; return }
      if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
        val frame = ByteArray(HEADER + info.size)
        head(frame)
        codec.getOutputBuffer(index)!!.apply { position(info.offset) }.get(frame, HEADER, info.size)
        out.write(frame)
      }
      codec.releaseOutputBuffer(index, false)
      if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
    }
  }

  /** The ADTS header (ISO 13818-7) of an AAC-LC mono frame. */
  private fun head(frame: ByteArray) {
    val size = frame.size
    frame[0] = 0xFF.toByte()
    frame[1] = 0xF1.toByte()
    frame[2] = (1 shl 6 or (RATE_INDEX shl 2)).toByte()
    frame[3] = (1 shl 6 or (size shr 11)).toByte()
    frame[4] = (size shr 3).toByte()
    frame[5] = (size and 7 shl 5 or 0x1F).toByte()
    frame[6] = 0xFC.toByte()
  }

  private companion object { const val WAIT = 10_000L }
}

/**
 * Make the M4A file players expect from what a [SoundFile] wrote; a frame cut short at its end is left out.
 * @return the file beside it and its length in seconds, or null when it holds no sound.
 */
internal fun finishSound(sound: File, rate: Int): Pair<File, Double>? {
  if (sound.length() <= HEADER) return null
  val done = File(sound.path.removeSuffix(".aac") + ".m4a")
  val muxer = MediaMuxer(done.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
  var frames = 0L
  try {
    // AudioSpecificConfig: AAC-LC, the rate's index, one channel.
    val config = 2 shl 11 or (RATE_INDEX shl 7) or (1 shl 3)
    val track = muxer.addTrack(MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 1).apply {
      setByteBuffer("csd-0", ByteBuffer.wrap(byteArrayOf((config shr 8).toByte(), config.toByte())))
    })
    muxer.start()
    val info = MediaCodec.BufferInfo()
    val head = ByteArray(HEADER)
    DataInputStream(sound.inputStream().buffered()).use { input ->
      try {
        while (true) {
          input.readFully(head)
          val size = (head[3].toInt() and 3 shl 11) or (head[4].toInt() and 0xFF shl 3) or (head[5].toInt() and 0xFF shr 5)
          val frame = ByteArray(size - HEADER)
          input.readFully(frame)
          info.set(0, frame.size, frames * FRAME * 1_000_000 / rate, MediaCodec.BUFFER_FLAG_KEY_FRAME)
          muxer.writeSampleData(track, ByteBuffer.wrap(frame), info)
          frames++
        }
      } catch (_: EOFException) { /* The end of the file, or of what was written of it. */ }
    }
    if (frames > 0) muxer.stop()
  } finally {
    muxer.release()
  }
  return if (frames > 0) done to frames * FRAME.toDouble() / rate else null
}
