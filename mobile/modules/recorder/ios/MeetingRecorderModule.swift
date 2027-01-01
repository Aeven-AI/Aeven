import AVFoundation
import ExpoModulesCore

private let rate = 16_000.0

/// Copy the frames of an ADTS file to an M4A file beside it, which players expect; nil when it holds no sound.
private func finish(_ sound: URL) throws -> [String: Any]? {
  func check(_ status: OSStatus) throws { if status != noErr { throw Exception(name: "SoundFile", description: "The sound file could not be finished (\(status))") } }
  func read<Value>(_ file: AudioFileID, _ property: AudioFilePropertyID, _ value: inout Value) throws {
    var size = UInt32(MemoryLayout<Value>.size)
    try withUnsafeMutablePointer(to: &value) { try check(AudioFileGetProperty(file, property, &size, $0)) }
  }
  var from: AudioFileID?
  guard FileManager.default.fileExists(atPath: sound.path), AudioFileOpenURL(sound as CFURL, .readPermission, kAudioFileAAC_ADTSType, &from) == noErr, let from = from else { return nil }
  defer { AudioFileClose(from) }
  var format = AudioStreamBasicDescription(), largest = UInt32(0)
  try read(from, kAudioFilePropertyDataFormat, &format)
  try read(from, kAudioFilePropertyPacketSizeUpperBound, &largest)

  let url = sound.deletingPathExtension().appendingPathExtension("m4a")
  var made: AudioFileID?
  try check(AudioFileCreateWithURL(url as CFURL, kAudioFileM4AType, &format, .eraseFile, &made))
  guard let to = made else { return nil }
  var frames = Int64(0)
  // Without sound or cut off by an error, there is no M4A file.
  defer { if frames == 0 { try? FileManager.default.removeItem(at: url) } }
  do {
    defer { AudioFileClose(to) }
    var cookieSize = UInt32(0)
    if AudioFileGetPropertyInfo(from, kAudioFilePropertyMagicCookieData, &cookieSize, nil) == noErr, cookieSize > 0 {
      var cookie = [UInt8](repeating: 0, count: Int(cookieSize))
      try check(AudioFileGetProperty(from, kAudioFilePropertyMagicCookieData, &cookieSize, &cookie))
      try check(AudioFileSetProperty(to, kAudioFilePropertyMagicCookieData, cookieSize, cookie))
    }
    let most = UInt32(256)
    var bytes = [UInt8](repeating: 0, count: Int(largest * most))
    var packets = [AudioStreamPacketDescription](repeating: AudioStreamPacketDescription(), count: Int(most))
    while true {
      var size = UInt32(bytes.count), count = most
      let status = AudioFileReadPacketData(from, false, &size, &packets, frames, &count, &bytes)
      // The end of the file, or a frame cut short there.
      if count == 0 || (status != noErr && status != kAudioFileEndOfFileError) { break }
      do { try check(AudioFileWritePackets(to, false, size, packets, frames, &count, bytes)) } catch { frames = 0; throw error }
      frames += Int64(count)
    }
  }
  if frames == 0 { return nil }
  let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber
  return ["uri": url.absoluteString, "size": size?.doubleValue ?? 0, "seconds": Double(frames) * Double(format.mFramesPerPacket) / format.mSampleRate]
}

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
    Events("sound")

    /// Record the microphone, whose permission must be granted.
    AsyncFunction("openMicrophone") {
      if let engine = self.engine {
        if engine.isRunning { return }
        // It stopped and did not come back by itself.
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try self.listen()
        return
      }
      try self.listen()
      self.watch()
    }.runOnQueue(queue)

    Function("close") {
      self.queue.async { self.release() }
    }

    /// Write the sound to a file from now on: its address, ending in `.aac`. Every frame of such a file has a header of
    /// its own, so whatever part was written when the system ended the app can be read.
    AsyncFunction("startFile") { (bits: Int, address: URL) in
      let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: bits]
      self.file = try AVAudioFile(forWriting: address, settings: settings, commonFormat: .pcmFormatInt16, interleaved: true)
    }.runOnQueue(queue)

    /// End the file and make the M4A file: its address, size and seconds.
    AsyncFunction("stopFile") { () -> [String: Any]? in
      guard let url = self.file?.url else { return nil }
      // The file is finished as the last reference to it goes.
      self.file = nil
      return try finish(url)
    }.runOnQueue(queue)

    /// Make the M4A file from one an earlier run of the app left behind.
    AsyncFunction("finishFile") { (address: URL) in try finish(address) }.runOnQueue(queue)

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
    sendEvent("sound", ["data": ArrayBuffer.copy(of: samples, count: Int(part.frameLength) * 2)])
  }

  /// A phone call, Siri, or headphones that come or go stop the engine; it goes on as soon as the system allows.
  private func watch() {
    let center = NotificationCenter.default
    func on(_ name: Notification.Name, _ when: @escaping (Notification) -> Bool = { _ in true }) {
      watches.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
        // The engine is read where it is written.
        self?.queue.async { if when(note) { self?.resume(tries: 5) } }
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
