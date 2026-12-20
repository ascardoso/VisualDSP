// A tiny VST3 host. Loads plugins from files, without installing them.
// play <frames> <noteOffFrame> <bundle> [<other bundle>]   stdin: mono input   stdout: L then R, then L then R after a save/restore round trip
// panel <bundle> <picture.png>   works the panel's knobs and keys in a window that is never shown, and prints one line of JSON
#import <Cocoa/Cocoa.h>
#include <cmath>
#include <map>
#include <vector>
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "public.sdk/source/vst/utility/stringconvert.h"
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "line %d: %s\n", __LINE__, #x); exit(3); } } while (0)
#define OK(x) CHECK((x) == Steinberg::kResultOk)
using namespace Steinberg; namespace V = Steinberg::Vst;

struct Plug : V::IComponentHandler {
    VST3::Hosting::Module::Ptr module; std::unique_ptr<V::PlugProvider> provider;
    IPtr<V::IComponent> part; IPtr<V::IEditController> knobs; FUnknownPtr<V::IAudioProcessor> audio{ nullptr };
    V::HostProcessData data; V::EventList events; V::ParameterChanges changes; V::ProcessContext time{};
    std::map<V::ParamID, double> edits; int begins = 0, moves = 0, ends = 0; bool effect;

    explicit Plug(const char* path) {
        std::string why; module = VST3::Hosting::Module::create(path, why); if (!module) { fprintf(stderr, "%s\n", why.c_str()); exit(2); }
        for (auto& c : module->getFactory().classInfos()) if (c.category() == kVstAudioEffectClass) {
            effect = c.subCategories()[0] == "Fx"; provider = std::make_unique<V::PlugProvider>(module->getFactory(), c, true); break;
        }
        CHECK(provider && provider->initialize()); part = provider->getComponentPtr(); knobs = provider->getControllerPtr(); CHECK(part && knobs);
        audio = part; CHECK(audio); OK(knobs->setComponentHandler(this));
        MemoryStream s; OK(part->getState(&s)); s.seek(0, IBStream::kIBSeekSet, nullptr); OK(knobs->setComponentState(&s));
        V::ProcessSetup setup{ V::kRealtime, V::kSample32, 512, 48000 }; OK(audio->setupProcessing(setup));
        CHECK(part->getBusCount(V::kEvent, V::kInput) == !effect);
        if (effect) OK(part->activateBus(V::kAudio, V::kInput, 0, true)); else OK(part->activateBus(V::kEvent, V::kInput, 0, true));
        OK(part->activateBus(V::kAudio, V::kOutput, 0, true));
        data.prepare(*part, 512, V::kSample32); data.inputEvents = &events; data.inputParameterChanges = &changes; data.processContext = &time;
        OK(part->setActive(true)); audio->setProcessing(true);
    }
    ~Plug() { audio->setProcessing(false); OK(part->setActive(false)); knobs->setComponentHandler(nullptr); data.unprepare(); audio = nullptr; part = nullptr; knobs = nullptr; provider.reset(); }
    void restart() { audio->setProcessing(false); OK(part->setActive(false)); OK(part->setActive(true)); audio->setProcessing(true); }
    void note(bool on, int pitch, int at = 0) {
        V::Event e{}; e.sampleOffset = at; e.type = on ? V::Event::kNoteOnEvent : V::Event::kNoteOffEvent;
        if (on) { e.noteOn.pitch = pitch; e.noteOn.velocity = 100 / 127.f; e.noteOn.noteId = -1; } else { e.noteOff.pitch = pitch; e.noteOff.noteId = -1; }
        OK(events.addEvent(e));
    }
    void turn(V::ParamID id, double v) { int32 i; changes.addParameterData(id, i)->addPoint(0, v, i); }
    void block(int n, const float* in, float* l, float* r) {
        for (auto& e : edits) turn(e.first, e.second); edits.clear();
        data.numSamples = n; if (effect) for (int c = 0; c < 2; c++) memcpy(data.inputs[0].channelBuffers32[c], in, n * 4);
        OK(audio->process(data)); events.clear(); changes.clearQueue(); time.projectTimeSamples += n;
        memcpy(l, data.outputs[0].channelBuffers32[0], n * 4); memcpy(r, data.outputs[0].channelBuffers32[1], n * 4);
    }
    float peak(int blocks) { float l[512], r[512], none[512] = {}, top = 0; while (blocks--) { block(512, none, l, r); for (float x : l) top = std::max(top, std::fabs(x)); } return top; }
    std::vector<V::ParameterInfo> list() { // what a person sees: no MIDI controllers, no bypass
        std::vector<V::ParameterInfo> o; V::ParameterInfo i;
        for (int k = 0; k < knobs->getParameterCount(); k++) { OK(knobs->getParameterInfo(k, i)); if (!(i.flags & (V::ParameterInfo::kIsHidden | V::ParameterInfo::kIsBypass))) o.push_back(i); }
        return o;
    }
    tresult PLUGIN_API beginEdit(V::ParamID) override { begins++; return kResultOk; }
    tresult PLUGIN_API performEdit(V::ParamID id, V::ParamValue v) override { moves++; edits[id] = v; return kResultOk; }
    tresult PLUGIN_API endEdit(V::ParamID) override { ends++; return kResultOk; }
    tresult PLUGIN_API restartComponent(int32) override { return kResultOk; }
    tresult PLUGIN_API queryInterface(const TUID id, void** o) override { QUERY_INTERFACE(id, o, FUnknown::iid, V::IComponentHandler) QUERY_INTERFACE(id, o, V::IComponentHandler::iid, V::IComponentHandler) *o = nullptr; return kNoInterface; }
    uint32 PLUGIN_API addRef() override { return 1; }
    uint32 PLUGIN_API release() override { return 1; }
};

static void play(Plug& p, const std::vector<float>& in, int off) {
    const int N = (int)in.size(); std::vector<float> l(N), r(N);
    const int sizes[] = { 128, 512, 37, 300 }; // hosts may change the block size at any time
    for (int pos = 0, k = 0; pos < N; k++) {
        const int n = std::min(sizes[k % 4], N - pos);
        if (!p.effect && pos == 0) p.note(true, 69);
        if (!p.effect && off >= pos && off < pos + n) p.note(false, 69, off - pos);
        p.block(n, &in[pos], &l[pos], &r[pos]); pos += n;
    }
    fwrite(l.data(), 4, N, stdout); fwrite(r.data(), 4, N, stdout);
}
static void wait(double s) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:s]]; }
static void find(NSView* v, NSString* cls, NSMutableArray* out) { if ([v.className hasPrefix:cls]) [out addObject:v]; for (NSView* s in v.subviews) find(s, cls, out); }
static NSEvent* mouse(NSEventType t, NSView* v, NSPoint p, int clicks) {
    return [NSEvent mouseEventWithType:t location:[v convertPoint:p toView:nil] modifierFlags:0 timestamp:0 windowNumber:v.window.windowNumber context:nil eventNumber:0 clickCount:clicks pressure:1];
}
static void panel(Plug& p, const char* picture) {
    [NSApplication sharedApplication]; NSApp.activationPolicy = NSApplicationActivationPolicyProhibited;
    auto view = owned(p.knobs->createView(V::ViewType::kEditor)); CHECK(view); OK(view->isPlatformTypeSupported(kPlatformTypeNSView));
    ViewRect size; OK(view->getSize(&size)); const NSRect frame = NSMakeRect(0, 0, size.getWidth(), size.getHeight());
    NSWindow* win = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO]; win.releasedWhenClosed = NO;
    NSView* content = win.contentView = [[NSView alloc] initWithFrame:frame]; OK(view->attached((__bridge void*)content, kPlatformTypeNSView)); CHECK(content.subviews.count == 1);

    const auto list = p.list(); NSMutableArray *knobs = [NSMutableArray new], *boards = [NSMutableArray new]; find(content, @"FaustBlocksKnob", knobs); find(content, @"FaustBlocksKeys", boards);
    CHECK(knobs.count == list.size()); CHECK(boards.count <= 1);
    auto get = [&](size_t i) { return p.knobs->getParamNormalized(list[i].id); };
    for (NSView* k in knobs) {
        std::vector<double> was; for (size_t i = 0; i < list.size(); i++) was.push_back(get(i));
        auto moved = [&] { std::vector<size_t> m; for (size_t i = 0; i < list.size(); i++) if (std::fabs(get(i) - was[i]) > 1e-6) m.push_back(i); return m; };
        [k mouseDown:mouse(NSEventTypeLeftMouseDown, k, NSMakePoint(32, 26), 1)];
        [k mouseDragged:mouse(NSEventTypeLeftMouseDragged, k, NSMakePoint(32, 46), 1)];
        const auto m = moved(); CHECK(m.size() == 1); CHECK(get(m[0]) < was[m[0]]); const auto id = list[m[0]].id;
        [k mouseDragged:mouse(NSEventTypeLeftMouseDragged, k, NSMakePoint(32, -400), 1)]; CHECK(get(m[0]) == 1 && p.edits[id] == 1); // the host hears the same value
        [k mouseUp:mouse(NSEventTypeLeftMouseUp, k, NSMakePoint(32, 26), 1)];
        [k mouseDown:mouse(NSEventTypeLeftMouseDown, k, NSMakePoint(32, 26), 2)]; CHECK(moved().empty()); // a double-click puts it back
        OK(p.knobs->setParamNormalized(id, 0)); wait(0.1); // automation
        const double low = p.knobs->normalizedParamToPlain(id, 0); CHECK(std::fabs([[k valueForKey:@"value"] doubleValue] - low) <= 1e-6 * std::max(1., std::fabs(low)));
        // What the host shows, typed back in, lands in the same place.
        V::String128 text; OK(p.knobs->getParamStringByValue(id, 1, text)); double v; OK(p.knobs->getParamValueByString(id, text, v)); CHECK(std::fabs(v - 1) < 0.01);
        OK(p.knobs->setParamNormalized(id, was[m[0]]));
    }
    CHECK(p.begins == (int)list.size() * 2 && p.ends == p.begins && p.moves >= (int)list.size() * 2); p.edits.clear();

    float note = 0;
    if (boards.count) {
        NSView* b = boards[0]; const NSPoint at = NSMakePoint(b.bounds.size.width / 2, b.bounds.size.height - 4);
        CHECK(p.peak(20) < 1e-6);
        [b mouseDown:mouse(NSEventTypeLeftMouseDown, b, at, 1)]; note = p.peak(40); CHECK(note > 0.001);
    }
    NSBitmapImageRep* pic = [content bitmapImageRepForCachingDisplayInRect:content.bounds]; [content cacheDisplayInRect:content.bounds toBitmapImageRep:pic];
    CHECK([[pic representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(picture) atomically:YES]);
    OK(view->removed()); CHECK(content.subviews.count == 0); [knobs removeAllObjects]; [boards removeAllObjects]; view = nullptr;
    if (note > 0) {
        p.peak(1500); CHECK(p.peak(20) < 1e-3); // closing the window while a key is down must let the note go
        FUnknownPtr<V::IMidiMapping> midi(p.knobs); CHECK(midi); V::ParamID pedal, bend; OK(midi->getMidiControllerAssignment(0, 3, V::kCtrlSustainOnOff, pedal)); OK(midi->getMidiControllerAssignment(0, 0, V::kPitchBend, bend));
        p.turn(pedal, 1); p.note(true, 60); p.peak(20); p.note(false, 60); p.peak(60); CHECK(p.peak(20) > 1e-3); // held by the pedal
        p.turn(pedal, 0); p.peak(1500); CHECK(p.peak(20) < 1e-3);
    }
    // With no sound running, as when a music app has its audio device closed, a knob still reaches what gets saved.
    wait(0.3);
    if (!list.empty()) {
        const double old = get(0), other = old > 0.5 ? 0 : 1; MemoryStream a, b, c; OK(p.part->getState(&a));
        OK(p.knobs->setParamNormalized(list[0].id, other)); OK(p.part->getState(&b)); CHECK(memcmp(a.getData(), b.getData(), a.getSize()));
        // While sound runs, only the host's own timing counts.
        p.peak(1); OK(p.knobs->setParamNormalized(list[0].id, old)); OK(p.part->getState(&c)); CHECK(!memcmp(b.getData(), c.getData(), b.getSize()));
    }
    printf("{\"width\":%d,\"height\":%d,\"knobs\":%zu,\"note\":%g}\n", size.getWidth(), size.getHeight(), list.size(), note);
}
int main(int argc, char** argv) { @autoreleasepool {
    auto host = owned(new V::HostApplication()); V::PluginContextFactory::instance().setPluginContext(host);
    if (!strcmp(argv[1], "panel")) { Plug p(argv[2]); panel(p, argv[3]); return 0; }
    std::vector<float> in(atoi(argv[2])); const int off = atoi(argv[3]); if (fread(in.data(), 4, in.size(), stdin)) {}
    std::unique_ptr<Plug> other; if (argc > 5) other = std::make_unique<Plug>(argv[5]);
    Plug p(argv[4]); play(p, in, off);
    // Move every knob, put the saved state back, restart: it must sound exactly as it did.
    MemoryStream s; OK(p.part->getState(&s)); for (auto& i : p.list()) p.turn(i.id, 1); p.peak(1);
    MemoryStream t; OK(p.part->getState(&t)); CHECK(p.list().empty() || s.getSize() != t.getSize() || memcmp(s.getData(), t.getData(), s.getSize()));
    s.seek(0, IBStream::kIBSeekSet, nullptr); OK(p.part->setState(&s)); s.seek(0, IBStream::kIBSeekSet, nullptr); OK(p.knobs->setComponentState(&s));
    p.restart(); play(p, in, off);
} }
