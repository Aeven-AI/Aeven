#import "TextFrames.h"

#import <react/featureflags/ReactNativeFeatureFlags.h>
#import <react/featureflags/ReactNativeFeatureFlagsOverridesOSSStable.h>

namespace {
/// The stable set React Native's factory installs, with two changes. Text whose line is lower than the font's own
/// (a heading with `line-height: 1`) is otherwise left unshifted, so its glyphs stand too high. And text is not cut at
/// its line box unless its style says `overflow: hidden`, as in CSS: glyphs of such a heading hang below the box.
class AevenFeatureFlags : public facebook::react::ReactNativeFeatureFlagsOverridesOSSStable {
 public:
  bool enableIOSCompressedTextFrameAdjustment() override { return true; }
  bool defaultTextToOverflowHidden() override { return false; }
};
}

@implementation AevenTextFrames
+ (void)seatCompressedText
{
  // The factory has overridden the flags once already, and a second plain override throws.
  facebook::react::ReactNativeFeatureFlags::dangerouslyForceOverride(std::make_unique<AevenFeatureFlags>());
}
@end
