import AVFoundation
import ExpoModulesCore

private let rate = 16_000.0
private let microphone = "me"

/**
 * Records the microphone, also with the screen locked or another app in front: 16 kHz mono 16-bit parts of a tenth of a
 * second reach JavaScript, and the same sound goes to one AAC file. iOS gives no app the sound of others or of calls.
 */
public final class MeetingRecorderModule: Module {
  /// Everything below runs here.
  private let queue = DispatchQueue(label: "io.aeven.recorder")
  private var engine: AVAudioEngine?
  private var watches: [NSObjectProtocol] = []
  private var file: AVAudioFile?

  public func definition() -> ModuleDefinition {
    Name("AevenRecorder")
    Events("sound", "ended")

    // Other apps' sound comes only through Apple's screen recording.
    Constant("recordsSystem") { false }

    /// Record the microphone, whose permission must be granted.
    AsyncFunction("openMicrophone") {
      if self.engine != nil { return }
      try self.listen()
      self.watch()
    }.runOnQueue(queue)

    Function("close") { (_: String) in
      self.queue.async { self.release() }
    }

    /// Write the sound to a file from now on.
    AsyncFunction("startFile") { (bits: Int) in
      let url = FileManager.default.temporaryDirectory.appendingPathComponent("recording-\(UUID().uuidString).m4a")
      let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: bits]
      self.file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatInt16, interleaved: true)
    }.runOnQueue(queue)

    /// Finish the file: its address and size.
    AsyncFunction("stopFile") { () -> [String: Any]? in
      guard let url = self.file?.url else { return nil }
      // The file is finished as the last reference to it goes.
      self.file = nil
      let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber
      return ["uri": url.absoluteString, "size": size?.doubleValue ?? 0]
    }.runOnQueue(queue)

    OnDestroy { self.queue.async { self.release() } }
  }

  private func listen() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP, .mixWithOthers])
    try session.setActive(true)
    let engine = AVAudioEngine()
    let given = engine.inputNode.outputFormat(forBus: 0)
    guard given.sampleRate > 0, given.channelCount > 0,
          let wanted = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
          let converter = AVAudioConverter(from: given, to: wanted) else { throw Exception(name: "NoMicrophone", description: "The microphone could not be opened") }
    engine.inputNode.installTap(onBus: 0, bufferSize: AVAudioFrameCount(given.sampleRate / 10), format: given) { [weak self] sound, _ in
      guard let part = AVAudioPCMBuffer(pcmFormat: wanted, frameCapacity: AVAudioFrameCount(Double(sound.frameLength) * rate / given.sampleRate) + 64) else { return }
      var taken = false
      converter.convert(to: part, error: nil) { _, status in
        status.pointee = taken ? .noDataNow : .haveData
        defer { taken = true }
        return taken ? nil : sound
      }
      if part.frameLength > 0 { self?.queue.async { self?.take(part) } }
    }
    engine.prepare()
    try engine.start()
    self.engine = engine
  }

  private func take(_ part: AVAudioPCMBuffer) {
    guard engine != nil, let samples = part.int16ChannelData?[0] else { return }
    try? file?.write(from: part)
    sendEvent("sound", ["source": microphone, "data": ArrayBuffer.copy(of: samples, count: Int(part.frameLength) * 2)])
  }

  /// A phone call, Siri, or headphones that come or go stop the engine; it goes on as soon as the system allows.
  private func watch() {
    let center = NotificationCenter.default
    func on(_ name: Notification.Name, _ when: @escaping (Notification) -> Bool = { _ in true }) {
      watches.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
        if when(note) { self?.queue.async { self?.resume(tries: 5) } }
      })
    }
    on(AVAudioSession.interruptionNotification) { note in
      (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) == .ended
    }
    on(.AVAudioEngineConfigurationChange) { [weak self] note in note.object as? AVAudioEngine === self?.engine }
    on(AVAudioSession.mediaServicesWereResetNotification)
    // An interruption can end without word of it.
    on(UIApplication.didBecomeActiveNotification) { [weak self] _ in self?.engine?.isRunning == false }
  }

  private func resume(tries: Int) {
    guard let old = engine else { return }
    old.inputNode.removeTap(onBus: 0)
    old.stop()
    if (try? listen()) != nil { return }
    if tries > 0 { queue.asyncAfter(deadline: .now() + 1) { [weak self] in self?.resume(tries: tries - 1) } }
  }

  private func release() {
    guard let engine = engine else { return }
    watches.forEach(NotificationCenter.default.removeObserver)
    watches = []
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    self.engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
