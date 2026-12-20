// VST3 plugin around an exported patch, built on Steinberg's VST3 SDK.
// The processor makes the sound, the controller holds the knobs and opens the panel. Hosts may keep the two far apart.
#import <Cocoa/Cocoa.h>
#include "synth.h"
#include "public.sdk/source/vst/vstaudioeffect.h"
#include "public.sdk/source/vst/vsteditcontroller.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "base/source/fstreamer.h"
#include "base/source/fstring.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmessage.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include <chrono>

using namespace Steinberg;
namespace V = Steinberg::Vst;

namespace {
const FUID kProcessor(VST3_PROCESSOR), kController(VST3_CONTROLLER);
constexpr bool hasNotes = POLY || !hasInput, hasBypass = hasInput && !POLY;
// VST3 hosts turn MIDI controllers into parameters, so the ones a synth listens to need IDs too.
enum : V::ParamID { kBypass = 0x7ffffff0, kBend, kSustain, kSoundOff, kNotesOff };
constexpr struct { V::CtrlNumber cc; V::ParamID id; const char16_t* name; double start; } MIDI[] = {
    { V::kPitchBend, kBend, u"Pitch bend", 0.5 }, { V::kCtrlSustainOnOff, kSustain, u"Sustain pedal", 0 },
    { V::kCtrlAllSoundsOff, kSoundOff, u"All sound off", 0 }, { V::kCtrlAllNotesOff, kNotesOff, u"All notes off", 0 } };

double now() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

/** The saved state: each knob's ID and value, so adding or removing blocks does not shift the others. */
template <class F> bool readState(IBStream* s, bool& bypass, F knob) {
    if (!s) return false;
    IBStreamer in(s, kLittleEndian); int32 version, count, off;
    if (!in.readInt32(version) || version != 1 || !in.readInt32(off) || !in.readInt32(count) || count < 0 || count > 100000) return false;
    bypass = off != 0;
    for (int32 i = 0; i < count; i++) {
        uint32 id; float v; if (!in.readInt32u(id) || !in.readFloat(v)) return false;
        const int k = paramIndex(id); if (k >= 0 && std::isfinite(v)) knob(k, std::clamp(v, PARAMS[k].min, PARAMS[k].max));
    }
    return true;
}

class Processor : public V::AudioEffect {
    std::atomic<float> values[kParams + 1]; std::atomic<bool> bypass{ false };
    std::atomic<double> lastBlock{ 0 };
    std::unique_ptr<Synth> synth; std::vector<float> inMem, outMem; int maxFrames = 0;
    Midi keys[64]; int pressed = 0; os_unfair_lock lock = OS_UNFAIR_LOCK_INIT; // from the panel's keyboard
public:
    Processor() { setControllerClass(kController); for (int i = 0; i < kParams; i++) values[i] = PARAMS[i].value; }
    static FUnknown* create(void*) { return static_cast<V::IAudioProcessor*>(new Processor()); }

    tresult PLUGIN_API initialize(FUnknown* host) override {
        if (tresult e = AudioEffect::initialize(host); e != kResultOk) return e;
        if (hasInput) addAudioInput(u"Input", V::SpeakerArr::kStereo);
        addAudioOutput(u"Output", V::SpeakerArr::kStereo);
        if (hasNotes) addEventInput(u"Notes", 16);
        return kResultOk;
    }
    tresult PLUGIN_API setBusArrangements(V::SpeakerArrangement* in, int32 ins, V::SpeakerArrangement* out, int32 outs) override {
        if (ins != hasInput || outs != 1 || out[0] != V::SpeakerArr::kStereo) return kResultFalse;
        if (ins && in[0] != V::SpeakerArr::kStereo && (POLY || in[0] != V::SpeakerArr::kMono)) return kResultFalse;
        return AudioEffect::setBusArrangements(in, ins, out, outs);
    }
    tresult PLUGIN_API canProcessSampleSize(int32 size) override { return size == V::kSample32 ? kResultTrue : kResultFalse; }
    uint32 PLUGIN_API getTailSamples() override { return (uint32)(processSetup.sampleRate * 10); }

    tresult PLUGIN_API setActive(TBool on) override {
        synth.reset();
        if (on) try {
            maxFrames = std::max<int>(1, processSetup.maxSamplesPerBlock);
            inMem.assign((size_t)maxFrames * 2, 0.f); outMem.assign((size_t)maxFrames * 2, 0.f);
            synth = std::make_unique<Synth>(processSetup.sampleRate, maxFrames); synth->knobs(values);
        } catch (...) { return kOutOfMemory; }
        return AudioEffect::setActive(on);
    }
    tresult PLUGIN_API notify(V::IMessage* m) override {
        int64 note, velocity; double v;
        // Knobs normally arrive with the sound. While the host has its audio device closed they would miss a save.
        if (m && FIDStringsEqual(m->getMessageID(), "knob")) {
            if (m->getAttributes()->getInt("id", note) != kResultOk || m->getAttributes()->getFloat("value", v) != kResultOk) return kResultFalse;
            if (now() - lastBlock > 0.2) set((V::ParamID)note, v);
            return kResultOk;
        }
        if (!m || !FIDStringsEqual(m->getMessageID(), "key")) return AudioEffect::notify(m);
        if (m->getAttributes()->getInt("note", note) != kResultOk || m->getAttributes()->getInt("velocity", velocity) != kResultOk) return kResultFalse;
        Lock g(lock); if (pressed < 64) keys[pressed++] = { 0, 9, (float)(note & 127), (float)(velocity & 127) };
        return kResultOk;
    }
    tresult PLUGIN_API getState(IBStream* s) override {
        if (!s) return kInvalidArgument;
        IBStreamer o(s, kLittleEndian); o.writeInt32(1); o.writeInt32(bypass); o.writeInt32(kParams);
        for (int i = 0; i < kParams; i++) { o.writeInt32u(idOf(PARAMS[i].name)); o.writeFloat(values[i]); }
        return kResultOk;
    }
    tresult PLUGIN_API setState(IBStream* s) override {
        bool off = false; if (!readState(s, off, [&](int i, float v) { values[i] = v; })) return kResultFalse;
        bypass = off; return kResultOk;
    }

    bool set(V::ParamID id, double v) {
        const int k = paramIndex(id);
        if (k >= 0) values[k] = fromPos(PARAMS[k], v); else if (id == kBypass) bypass = v >= 0.5; else return false;
        return true;
    }
    tresult PLUGIN_API process(V::ProcessData& d) override {
        const int n = d.numSamples; lastBlock = now();
        if (!synth || n > maxFrames || (n && d.symbolicSampleSize != V::kSample32)) return kResultFalse;
        Midi ev[1024]; int count = 0;
        auto add = [&](int at, uint8_t kind, float a, float b) { if (count < 1024) ev[count++] = { (UInt32)std::max(0, at), kind, a, b }; };
        { Lock g(lock); std::copy(keys, keys + pressed, ev); count = pressed; pressed = 0; }
        if (d.inputParameterChanges) for (int32 q = 0; q < d.inputParameterChanges->getParameterCount(); q++) {
            auto* queue = d.inputParameterChanges->getParameterData(q); if (!queue) continue;
            const V::ParamID id = queue->getParameterId(); const int32 points = queue->getPointCount();
            int32 at; V::ParamValue v;
            if (points < 1 || queue->getPoint(points - 1, at, v) != kResultTrue || set(id, v)) continue;
            if (hasNotes) for (int32 p = 0; p < points; p++) {
                if (queue->getPoint(p, at, v) != kResultTrue) continue;
                const int bend = (int)lround(std::clamp(v, 0., 1.) * 16383);
                if (id == kBend) add(at, 0xE, bend & 127, bend >> 7);
                else if (id == kSustain) add(at, 0xB, 64, (float)(v * 127));
                else if (id == kSoundOff) add(at, 0xB, 120, 0);
                else if (id == kNotesOff) add(at, 0xB, 123, 0);
            }
        }
        if (hasNotes && d.inputEvents) for (int32 i = 0; i < d.inputEvents->getEventCount(); i++) {
            V::Event e; if (d.inputEvents->getEvent(i, e) != kResultOk) continue;
            if (e.type == V::Event::kNoteOnEvent) add(e.sampleOffset, 9, e.noteOn.pitch, std::max(1.f, e.noteOn.velocity * 127.f));
            else if (e.type == V::Event::kNoteOffEvent) add(e.sampleOffset, 8, e.noteOff.pitch, 0);
        }
        float *in[2] = { inMem.data(), inMem.data() + maxFrames }, *out[2] = { outMem.data(), outMem.data() + maxFrames };
        // The host may hand over one buffer for both directions, so the input is copied first.
        if (hasInput) for (int c = 0; c < 2; c++) {
            const int have = n && d.numInputs > 0 && d.inputs[0].channelBuffers32 ? d.inputs[0].numChannels : 0;
            const float* from = have ? d.inputs[0].channelBuffers32[std::min(c, have - 1)] : nullptr;
            if (from) memcpy(in[c], from, n * sizeof(float)); else memset(in[c], 0, n * sizeof(float));
        }
        fenv_t env; fegetenv(&env); fesetenv(NO_DENORMALS);
        synth->knobs(values);
        synth->play(n, hasInput ? in : nullptr, out, ev, count);
        fesetenv(&env);
        if (n && d.numOutputs > 0 && d.outputs[0].channelBuffers32) {
            float** const from = hasBypass && bypass ? in : out;
            for (int c = 0; c < d.outputs[0].numChannels; c++) if (float* to = d.outputs[0].channelBuffers32[c]) {
                if (c < 2) memcpy(to, from[c], n * sizeof(float)); else memset(to, 0, n * sizeof(float));
            }
            d.outputs[0].silenceFlags = 0;
        }
        return kResultOk;
    }
};

struct KnobParameter : V::Parameter {
    const Knob& k;
    explicit KnobParameter(const Knob& knob)
        : Parameter(String(knob.label).text16(), idOf(knob.name), String(knob.unitName).text16(), toPos(knob, knob.value)), k(knob) {}
    void toString(V::ParamValue v, V::String128 s) const override { String(shownValue(fromPos(k, v)).c_str()).copyTo16(s, 0, 127); }
    bool fromString(const V::TChar* s, V::ParamValue& v) const override {
        double x; if (!String(s).scanFloat(x)) return false;
        v = toPos(k, x); return true;
    }
    V::ParamValue toPlain(V::ParamValue v) const override { return fromPos(k, v); }
    V::ParamValue toNormalized(V::ParamValue v) const override { return toPos(k, v); }
};

class Controller : public V::EditController, public V::IMidiMapping {
public:
    static FUnknown* create(void*) { return static_cast<V::IEditController*>(new Controller()); }
    tresult PLUGIN_API initialize(FUnknown* host) override {
        if (tresult e = EditController::initialize(host); e != kResultOk) return e;
        for (int i = 0; i < kParams; i++) parameters.addParameter(new KnobParameter(PARAMS[i]));
        if (hasBypass) parameters.addParameter(u"Bypass", nullptr, 1, 0, V::ParameterInfo::kCanAutomate | V::ParameterInfo::kIsBypass, kBypass);
        if (hasNotes) for (auto& m : MIDI) parameters.addParameter(m.name, nullptr, 0, m.start, V::ParameterInfo::kIsHidden, m.id);
        return kResultOk;
    }
    tresult PLUGIN_API setComponentState(IBStream* s) override {
        bool off = false; if (!readState(s, off, [&](int i, float v) { EditController::setParamNormalized(idOf(PARAMS[i].name), toPos(PARAMS[i], v)); })) return kResultFalse;
        if (hasBypass) EditController::setParamNormalized(kBypass, off);
        return kResultOk;
    }
    tresult PLUGIN_API setParamNormalized(V::ParamID id, V::ParamValue v) override {
        const tresult e = EditController::setParamNormalized(id, v);
        if (e == kResultTrue) if (auto m = owned(allocateMessage())) {
            m->setMessageID("knob"); m->getAttributes()->setInt("id", id); m->getAttributes()->setFloat("value", v); sendMessage(m);
        }
        return e;
    }
    tresult PLUGIN_API getMidiControllerAssignment(int32 bus, int16, V::CtrlNumber cc, V::ParamID& id) override {
        if (hasNotes && bus == 0) for (auto& m : MIDI) if (m.cc == cc) { id = m.id; return kResultTrue; }
        return kResultFalse;
    }
    IPlugView* PLUGIN_API createView(FIDString name) override;
    void key(int note, int velocity) {
        auto m = owned(allocateMessage()); if (!m) return;
        m->setMessageID("key"); m->getAttributes()->setInt("note", note); m->getAttributes()->setInt("velocity", velocity);
        sendMessage(m);
    }
    OBJ_METHODS(Controller, EditController)
    DEFINE_INTERFACES
        DEF_INTERFACE(V::IMidiMapping)
    END_DEFINE_INTERFACES(EditController)
    REFCOUNT_METHODS(EditController)
};

struct VSTHost : Host {
    IPtr<Controller> c;
    explicit VSTHost(Controller* x) : c(x) {}
    float get(int i) override { return fromPos(PARAMS[i], c->getParamNormalized(idOf(PARAMS[i].name))); }
    void begin(int i) override { c->beginEdit(idOf(PARAMS[i].name)); }
    void set(int i, float v) override { const auto id = idOf(PARAMS[i].name); const double p = toPos(PARAMS[i], v); c->setParamNormalized(id, p); c->performEdit(id, p); }
    void end(int i) override { c->endEdit(idOf(PARAMS[i].name)); }
    void key(int note, int velocity) override { c->key(note, velocity); }
};

class View : public V::EditorView {
    NSView* panel;
public:
    explicit View(Controller* c) : EditorView(c), panel(makePanel(std::make_shared<VSTHost>(c))) {
        rect = ViewRect(0, 0, (int32)ceil(panel.frame.size.width), (int32)ceil(panel.frame.size.height));
    }
    tresult PLUGIN_API isPlatformTypeSupported(FIDString type) override { return FIDStringsEqual(type, kPlatformTypeNSView) ? kResultTrue : kResultFalse; }
    void attachedToParent() override { [(__bridge NSView*)systemWindow addSubview:panel]; EditorView::attachedToParent(); }
    void removedFromParent() override { [panel removeFromSuperview]; EditorView::removedFromParent(); }
};
IPlugView* PLUGIN_API Controller::createView(FIDString name) {
    return hasPanel && FIDStringsEqual(name, V::ViewType::kEditor) ? new View(this) : nullptr;
}
} // namespace

SMTG_EXPORT_SYMBOL IPluginFactory* PLUGIN_API GetPluginFactory() {
    if (gPluginFactory) { gPluginFactory->addRef(); return gPluginFactory; }
    static PFactoryInfo info("Faust Blocks", "", "", V::kDefaultFactoryFlags);
    gPluginFactory = new CPluginFactory(info);
    static const PClassInfo2 sound(kProcessor.toTUID(), PClassInfo::kManyInstances, kVstAudioEffectClass, VST3_NAME, V::kDistributable, hasNotes ? V::PlugType::kInstrumentSynth : V::PlugType::kFx, nullptr, VST3_VERSION, kVstVersionString);
    static const PClassInfo2 knobs(kController.toTUID(), PClassInfo::kManyInstances, kVstComponentControllerClass, VST3_NAME, 0, "", nullptr, VST3_VERSION, kVstVersionString);
    gPluginFactory->registerClass(&sound, Processor::create);
    gPluginFactory->registerClass(&knobs, Controller::create);
    return gPluginFactory;
}
