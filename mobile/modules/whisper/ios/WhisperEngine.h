#import <Foundation/Foundation.h>

/// Whisper with the desktop's settings; every call but `cancel` comes from one thread at a time.
@interface WhisperEngine : NSObject
/// Load the model, on the graphics processor or the main one; a model loaded the other way is replaced.
- (BOOL)loadModel:(nonnull NSString *)model vad:(nonnull NSString *)vad gpu:(BOOL)gpu NS_SWIFT_NAME(load(model:vad:gpu:));
- (void)unload;
/// Transcribe a 16 kHz mono 16-bit WAV: the reply line of the desktop's worker.
- (nonnull NSString *)transcribe:(nonnull NSData *)wav language:(nonnull NSString *)language NS_SWIFT_NAME(transcribe(_:language:));
/// End the transcription that is running.
- (void)cancel;
@end
