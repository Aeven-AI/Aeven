#import <Foundation/Foundation.h>

/// React Native's switches for text in a line lower than its font's own line.
@interface AevenTextFrames : NSObject
/// Seat such text where CSS does and leave it uncut, before React Native lays out its first text. Call once, after React Native's factory
/// has set its own feature flags and before a surface starts.
+ (void)seatCompressedText;
@end
