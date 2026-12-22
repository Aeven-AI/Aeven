package io.aeven.recorder

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File

/** Writes 16-bit mono sound to an AAC file, on the thread that reads the sound. */
internal class SoundFile(val file: File, private val rate: Int, bits: Int) {
  private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
    configure(MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 1).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, bits)
    }, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    start()
  }
  private val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
  private val info = MediaCodec.BufferInfo()
  private var track = -1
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

  /** Finish the file. */
  fun close() {
    try {
      var index = codec.dequeueInputBuffer(WAIT)
      while (index < 0) { drain(false); index = codec.dequeueInputBuffer(WAIT) }
      codec.queueInputBuffer(index, 0, 0, written * 1_000_000 / rate, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
      drain(true)
      if (track >= 0) muxer.stop()
    } finally {
      codec.release()
      muxer.release()
    }
  }

  private fun drain(toEnd: Boolean) {
    while (true) {
      val index = codec.dequeueOutputBuffer(info, if (toEnd) WAIT else 0)
      if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = muxer.addTrack(codec.outputFormat); muxer.start(); continue }
      if (index < 0) { if (toEnd) continue; return }
      if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) muxer.writeSampleData(track, codec.getOutputBuffer(index)!!, info)
      codec.releaseOutputBuffer(index, false)
      if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
    }
  }

  private companion object { const val WAIT = 10_000L }
}
