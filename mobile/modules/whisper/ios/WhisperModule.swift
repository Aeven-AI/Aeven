import CryptoKit
import ExpoModulesCore
import UIKit

/** Whisper on the phone, with the desktop's model and settings. Everything but `cancel` runs one after another on a queue of its own. */
public final class WhisperModule: Module {
  private let queue = DispatchQueue(label: "io.aeven.whisper", qos: .userInitiated)
  private let engine = WhisperEngine()
  private var files: (model: String, vad: String)?

  public func definition() -> ModuleDefinition {
    Name("AevenWhisper")

    Constant("available") { true }

    /// Load the model; it stays in memory until `unload`.
    AsyncFunction("load") { (model: URL, vad: URL) in
      // The model can be fetched again, so it stays out of the phone's backup.
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      var folder = model.deletingLastPathComponent()
      try folder.setResourceValues(values)
      self.files = (model.path, vad.path)
      try self.load(gpu: self.inFront())
    }.runOnQueue(queue)

    AsyncFunction("unload") { self.engine.unload() }.runOnQueue(queue)

    /// Transcribe a 16 kHz mono 16-bit WAV in base64: the reply line of the desktop's worker.
    AsyncFunction("transcribe") { (language: String, wav: String) -> String in
      guard let sound = Data(base64Encoded: wav) else { throw Exception(name: "InvalidAudio", description: "The recording could not be read") }
      let gpu = self.inFront()
      try self.load(gpu: gpu)
      let reply = self.engine.transcribe(sound, language: language)
      // The app went to the background halfway.
      guard gpu, reply.hasPrefix("{\"error\""), !self.inFront() else { return reply }
      try self.load(gpu: false)
      return self.engine.transcribe(sound, language: language)
    }.runOnQueue(queue)

    /// End the transcription that is running.
    Function("cancel") { self.engine.cancel() }

    AsyncFunction("sha256") { (file: URL) -> String in
      let handle = try FileHandle(forReadingFrom: file)
      defer { try? handle.close() }
      var digest = SHA256()
      while let part = try handle.read(upToCount: 1 << 20), !part.isEmpty { digest.update(data: part) }
      return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }.runOnQueue(queue)

    OnDestroy { self.engine.cancel() }
  }

  private func load(gpu: Bool) throws {
    guard let files = files, engine.load(model: files.model, vad: files.vad, gpu: gpu) else { throw Exception(name: "NoModel", description: "The speech model could not be loaded") }
  }

  /// iOS lets no app use the graphics processor in the background, such as during a recording with the screen locked.
  private func inFront() -> Bool {
    #if targetEnvironment(simulator)
    return false
    #else
    return DispatchQueue.main.sync { UIApplication.shared.applicationState != .background }
    #endif
  }
}
