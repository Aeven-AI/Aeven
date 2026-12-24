#import "WhisperEngine.h"

#include "recognizer.hpp"

#include <algorithm>
#include <atomic>

/// The bytes of a WAV file's header.
static const NSUInteger kHeader = 44;

@implementation WhisperEngine {
  avn_whisper::Options _options;
  whisper_context *_context;
  std::atomic<bool> _cancelled;
}

- (BOOL)loadModel:(NSString *)model vad:(NSString *)vad gpu:(BOOL)gpu {
  if (_context != nullptr && _options.gpu == gpu) return YES;
  [self unload];
  _options.model = model.UTF8String;
  _options.vad_model = vad.UTF8String;
  _options.gpu = gpu;
  // The small cores would hold up the others.
  _options.threads = std::clamp(static_cast<int>(NSProcessInfo.processInfo.activeProcessorCount) - 2, 2, 6);
  _context = avn_whisper::load(_options);
  return _context != nullptr;
}

- (void)unload {
  if (_context != nullptr) whisper_free(_context);
  _context = nullptr;
}

- (NSString *)transcribe:(NSData *)wav language:(NSString *)language {
  _cancelled = false;
  if (_context == nullptr) return @(avn_whisper::error_reply("inference", "The speech model is not loaded").c_str());
  const auto *sound = reinterpret_cast<const int16_t *>(static_cast<const char *>(wav.bytes) + kHeader);
  std::vector<float> samples(wav.length > kHeader ? (wav.length - kHeader) / 2 : 0);
  std::transform(sound, sound + samples.size(), samples.begin(), [](int16_t value) { return static_cast<float>(value) / 32768.0f; });
  return @(avn_whisper::transcribe(_context, _options, language.UTF8String, samples,
    [](void *data) { return static_cast<std::atomic<bool> *>(data)->load(); }, &_cancelled).c_str());
}

- (void)cancel { _cancelled = true; }

- (void)dealloc { [self unload]; }
@end
