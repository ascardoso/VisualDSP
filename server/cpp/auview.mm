// Hands the panel to Audio Unit hosts. It reaches the plugin only through the Audio Unit API, as a host would.
#import <Cocoa/Cocoa.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AudioUnit/AUCocoaUIView.h>
#include "config.h"

#define JOIN_(a, b) a##b
#define JOIN(a, b) JOIN_(a, b)
#define FBFactory JOIN(FaustBlocksFactory_, PANEL_ID)

namespace {
struct AUHost : Host {
    AudioUnit unit;
    explicit AUHost(AudioUnit u) : unit(u) {}
    AudioUnitParameter at(int i) { return { unit, idOf(PARAMS[i].name), kAudioUnitScope_Global, 0 }; }
    void tell(int i, AudioUnitEventType type) {
        AudioUnitEvent e{}; e.mEventType = type; e.mArgument.mParameter = at(i);
        AUEventListenerNotify(nullptr, nullptr, &e);
    }
    float get(int i) override { float v = PARAMS[i].value; AudioUnitGetParameter(unit, idOf(PARAMS[i].name), kAudioUnitScope_Global, 0, &v); return v; }
    void begin(int i) override { tell(i, kAudioUnitEvent_BeginParameterChangeGesture); }
    void set(int i, float v) override { const auto p = at(i); AUParameterSet(nullptr, nullptr, &p, v, 0); }
    void end(int i) override { tell(i, kAudioUnitEvent_EndParameterChangeGesture); }
    void key(int note, int velocity) override { MusicDeviceMIDIEvent(unit, velocity ? 0x90 : 0x80, note, velocity, 0); }
};
} // namespace

@interface FBFactory : NSObject <AUCocoaUIBase>
@end
@implementation FBFactory
- (unsigned)interfaceVersion { return 0; }
- (NSString*)description { return @(PANEL_TITLE); }
- (NSView*)uiViewForAudioUnit:(AudioUnit)u withSize:(NSSize)size { return makePanel(std::make_shared<AUHost>(u)); }
@end
