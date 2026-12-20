// Opens a plugin's panel the way a music app does, in a window that is never shown, and works its knobs and keys.
// usage: panelhost <type> <binary> <picture.png>     prints one line of JSON
#import <Cocoa/Cocoa.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AudioUnit/AUCocoaUIView.h>
#include <dlfcn.h>
#include <vector>
#define OK(x) do { OSStatus e_ = (x); if (e_) { fprintf(stderr, "line %d: error %d\n", __LINE__, (int)e_); exit(2); } } while (0)
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "line %d: %s\n", __LINE__, #x); exit(3); } } while (0)
static OSStatus quiet(void*, AudioUnitRenderActionFlags*, const AudioTimeStamp*, UInt32, UInt32 n, AudioBufferList* io) { for (UInt32 c = 0; c < io->mNumberBuffers; c++) memset(io->mBuffers[c].mData, 0, n * 4); return noErr; }
static void wait(double s) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:s]]; }
static void find(NSView* v, NSString* cls, NSMutableArray* out) { if ([v.className hasPrefix:cls]) [out addObject:v]; for (NSView* s in v.subviews) find(s, cls, out); }
static NSEvent* mouse(NSEventType t, NSView* v, NSPoint p, int clicks) {
    return [NSEvent mouseEventWithType:t location:[v convertPoint:p toView:nil] modifierFlags:0 timestamp:0 windowNumber:v.window.windowNumber context:nil eventNumber:0 clickCount:clicks pressure:1];
}
/** A pointer stuck at the edge of the screen: it stays put, but the mouse still reports movement. */
static NSEvent* stuck(CGEventType t, int dy) {
    CGEventRef e = CGEventCreateMouseEvent(nullptr, t, CGPointZero, kCGMouseButtonLeft); CGEventSetFlags(e, (CGEventFlags)0);
    CGEventSetIntegerValueField(e, kCGMouseEventClickState, 1); CGEventSetIntegerValueField(e, kCGMouseEventDeltaY, dy);
    NSEvent* n = [NSEvent eventWithCGEvent:e]; CFRelease(e); return n;
}
static float peak(AudioUnit u, int blocks) {
    static double at = 0; float l[512], r[512], top = 0;
    for (int b = 0; b < blocks; b++) {
        struct { AudioBufferList b; AudioBuffer more; } io; io.b.mNumberBuffers = 2; io.b.mBuffers[0] = { 1, sizeof l, l }; io.b.mBuffers[1] = { 1, sizeof r, r };
        AudioTimeStamp t{}; t.mSampleTime = at; t.mFlags = kAudioTimeStampSampleTimeValid; AudioUnitRenderActionFlags f = 0;
        OK(AudioUnitRender(u, &f, &t, 0, 512, &io.b)); at += 512; for (float x : l) top = std::max(top, std::fabs(x));
    }
    return top;
}
int main(int, char** argv) { @autoreleasepool {
    [NSApplication sharedApplication]; NSApp.activationPolicy = NSApplicationActivationPolicyProhibited;
    void* h = dlopen(argv[2], RTLD_NOW); CHECK(h);
    const OSType type = argv[1][0] << 24 | argv[1][1] << 16 | argv[1][2] << 8 | argv[1][3]; const bool keys = type != 'aufx';
    AudioComponentDescription d{ type, 'test', 'TstB', 0, 0 };
    AudioUnit u; OK(AudioComponentInstanceNew(AudioComponentRegister(&d, CFSTR("test"), 1, (AudioComponentFactoryFunction)dlsym(h, "FaustBlocksFactory")), &u));
    if (!keys) { AURenderCallbackStruct cb{ quiet, nullptr }; OK(AudioUnitSetProperty(u, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &cb, sizeof cb)); }
    OK(AudioUnitInitialize(u));

    AudioUnitCocoaViewInfo info; UInt32 size = sizeof info; OK(AudioUnitGetProperty(u, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, &info, &size));
    NSBundle* bundle = [NSBundle bundleWithURL:CFBridgingRelease(info.mCocoaAUViewBundleLocation)]; CHECK(bundle);
    Class cls = [bundle classNamed:CFBridgingRelease(info.mCocoaAUViewClass[0])]; CHECK(cls); CHECK([cls conformsToProtocol:@protocol(AUCocoaUIBase)]);
    NSView* view = [[cls new] uiViewForAudioUnit:u withSize:NSMakeSize(400, 300)]; CHECK(view);
    NSWindow* win = [[NSWindow alloc] initWithContentRect:view.frame styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO]; win.releasedWhenClosed = NO;
    win.contentView = [[NSView alloc] initWithFrame:view.frame]; [win.contentView addSubview:view];

    UInt32 bytes; OK(AudioUnitGetPropertyInfo(u, kAudioUnitProperty_ParameterList, 0, 0, &bytes, nullptr));
    std::vector<AudioUnitParameterID> ids(bytes / 4); OK(AudioUnitGetProperty(u, kAudioUnitProperty_ParameterList, 0, 0, ids.data(), &bytes));
    auto get = [&](AudioUnitParameterID id) { float v; OK(AudioUnitGetParameter(u, id, 0, 0, &v)); return v; };
    NSMutableArray *knobs = [NSMutableArray new], *boards = [NSMutableArray new]; find(view, @"FaustBlocksKnob", knobs); find(view, @"FaustBlocksKeys", boards);
    CHECK(knobs.count == ids.size()); CHECK(boards.count == (keys ? 1 : 0));
    for (NSView* k in knobs) { CHECK(NSContainsRect(k.superview.bounds, k.frame)); for (NSView* o in knobs) CHECK(o == k || !NSIntersectsRect(o.frame, k.frame)); }

    // What a host records: start of a gesture, values, end of it.
    __block int begins = 0, ends = 0, moves = 0; AUEventListenerRef ear;
    OK(AUEventListenerCreateWithDispatchQueue(&ear, 0.001f, 0.001f, dispatch_get_main_queue(), ^(void*, const AudioUnitEvent* e, UInt64, Float32) {
        if (e->mEventType == kAudioUnitEvent_BeginParameterChangeGesture) begins++; else if (e->mEventType == kAudioUnitEvent_EndParameterChangeGesture) ends++; else moves++;
    }));
    for (auto id : ids) for (auto t : { kAudioUnitEvent_ParameterValueChange, kAudioUnitEvent_BeginParameterChangeGesture, kAudioUnitEvent_EndParameterChangeGesture }) { AudioUnitEvent e{}; e.mEventType = t; e.mArgument.mParameter = { u, id, 0, 0 }; OK(AUEventListenerAddEventType(ear, nullptr, &e)); }

    for (NSView* k in knobs) {
        std::vector<float> was; for (auto id : ids) was.push_back(get(id));
        auto moved = [&] { std::vector<int> m; for (size_t i = 0; i < ids.size(); i++) if (get(ids[i]) != was[i]) m.push_back((int)i); return m; };
        [k mouseDown:mouse(NSEventTypeLeftMouseDown, k, NSMakePoint(32, 26), 1)];
        [k mouseDragged:mouse(NSEventTypeLeftMouseDragged, k, NSMakePoint(32, 46), 1)];
        const auto m = moved(); CHECK(m.size() == 1); const float down = get(ids[m[0]]); CHECK(down < was[m[0]]);
        [k mouseDragged:mouse(NSEventTypeLeftMouseDragged, k, NSMakePoint(32, -400), 1)];
        AudioUnitParameterInfo i; UInt32 n = sizeof i; OK(AudioUnitGetProperty(u, kAudioUnitProperty_ParameterInfo, 0, ids[m[0]], &i, &n)); CHECK(get(ids[m[0]]) == i.maxValue);
        [k mouseUp:mouse(NSEventTypeLeftMouseUp, k, NSMakePoint(32, 26), 1)];
        [k mouseDown:mouse(NSEventTypeLeftMouseDown, k, NSMakePoint(32, 26), 2)]; CHECK(moved().empty()); // a double-click puts it back
        [k mouseDown:stuck(kCGEventLeftMouseDown, 0)]; [k mouseDragged:stuck(kCGEventLeftMouseDragged, -400)]; CHECK(get(ids[m[0]]) == i.maxValue); [k mouseUp:stuck(kCGEventLeftMouseUp, 0)];
        // The host moves the parameter behind the panel's back, as automation does.
        OK(AudioUnitSetParameter(u, ids[m[0]], 0, 0, i.minValue, 0)); wait(0.1); CHECK([[k valueForKey:@"value"] floatValue] == i.minValue);
        OK(AudioUnitSetParameter(u, ids[m[0]], 0, 0, was[m[0]], 0));
    }
    wait(0.1);
    CHECK(begins == (int)ids.size() * 3 && ends == begins && moves >= (int)ids.size() * 2); // a knob that starts at its maximum has nowhere to go when pushed up

    float note = 0, after = 0;
    if (keys) {
        NSView* b = boards[0]; const NSPoint p = NSMakePoint(b.bounds.size.width / 2, b.bounds.size.height - 4);
        CHECK(peak(u, 20) < 1e-6);
        [b mouseDown:mouse(NSEventTypeLeftMouseDown, b, p, 1)]; note = peak(u, 40); CHECK(note > 0.001);
    }
    NSBitmapImageRep* pic = [view bitmapImageRepForCachingDisplayInRect:view.bounds]; [view cacheDisplayInRect:view.bounds toBitmapImageRep:pic];
    CHECK([[pic representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(argv[3]) atomically:YES]);
    // Closing the window while a key is down must let the note go.
    __weak NSView* gone = view; [view removeFromSuperview];
    if (keys) { peak(u, 1500); after = peak(u, 20); CHECK(after < 1e-3); }
    const NSSize s = view.frame.size; [knobs removeAllObjects]; [boards removeAllObjects]; view = nil; (void)gone;
    OK(AUListenerDispose(ear)); OK(AudioComponentInstanceDispose(u)); wait(0.1);
    printf("{\"width\":%g,\"height\":%g,\"knobs\":%zu,\"note\":%g}\n", s.width, s.height, ids.size(), note);
} }
