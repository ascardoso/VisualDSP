// Audio Unit (version 2) around an exported patch. Uses only macOS's own headers.
#include <AudioToolbox/AudioToolbox.h>
#include <CoreMIDI/CoreMIDI.h>
#include <dlfcn.h>
#include "synth.h"

namespace {
AudioUnitParameterID paramID(int i) { return idOf(PARAMS[i].name); }

struct Listener { AudioUnitPropertyID id; AudioUnitPropertyListenerProc proc; void* user; };
struct Plugin {
    AudioComponentPlugInInterface api;   // must come first: the host's handle points here
    AudioComponentInstance self = nullptr;
    std::atomic<float> values[kParams + 1];
    std::unique_ptr<Synth> synth;
    double rate = 44100; UInt32 maxFrames = 1156, inCh = 2;
    std::vector<float> inMem, outMem;
    AURenderCallbackStruct pull{}; AudioUnitConnection wire{};
    std::vector<Listener> listeners;
    AURenderCallbackStruct notify[16]; int notifies = 0;
    Midi queue[1024]; int queued = 0;
    os_unfair_lock lock = OS_UNFAIR_LOCK_INIT;
    std::atomic<bool> resetting{ false }, bypass{ false };
    OSStatus lastError = noErr;
    AUPreset preset{ -1, CFSTR("Untitled") };

    Plugin() { for (int i = 0; i < kParams; i++) values[i] = PARAMS[i].value; CFRetain(preset.presetName); }
    ~Plugin() { CFRelease(preset.presetName); }
    void changed(AudioUnitPropertyID id, AudioUnitScope s = kAudioUnitScope_Global) {
        auto copy = listeners;
        for (auto& l : copy) if (l.id == id) l.proc(l.user, self, id, s, 0);
    }
    OSStatus push(Midi e) { Lock g(lock); if (queued < 1024) queue[queued++] = e; return noErr; }
};
Plugin* P(void* s) { return static_cast<Plugin*>(s); }

/** Tells the host where the window's code is: this same bundle, wherever it was loaded from. */
OSStatus panelInfo(AudioUnitCocoaViewInfo* out) {
    Dl_info me; if (!dladdr((const void*)PARAMS, &me) || !me.dli_fname) return kAudioUnitErr_InvalidProperty;
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(nullptr, (const UInt8*)me.dli_fname, strlen(me.dli_fname), false);
    for (int i = 0; url && i < 3; i++) { CFURLRef up = CFURLCreateCopyDeletingLastPathComponent(nullptr, url); CFRelease(url); url = up; } // Contents/MacOS/name
    if (!url) return kAudioUnitErr_InvalidProperty;
    out->mCocoaAUViewBundleLocation = url; out->mCocoaAUViewClass[0] = CFStringCreateWithCString(nullptr, PANEL_CLASS, kCFStringEncodingUTF8);
    return noErr;
}

AudioStreamBasicDescription format(double rate, UInt32 ch) {
    return { rate, kAudioFormatLinearPCM, kAudioFormatFlagsNativeFloatPacked | kAudioFormatFlagIsNonInterleaved, 4, 1, 4, ch, 32, 0 };
}

OSStatus Initialize(void* s) {
    auto* p = P(s);
    if (p->synth) return noErr;
    try {
        p->inMem.assign((size_t)p->maxFrames * 2, 0.f); p->outMem.assign((size_t)p->maxFrames * 2, 0.f);
        auto fresh = std::make_unique<Synth>(p->rate, p->maxFrames);
        fresh->knobs(p->values);
        p->synth = std::move(fresh);
    } catch (...) { return kAudioUnitErr_FailedInitialization; }
    return noErr;
}
OSStatus Uninitialize(void* s) { P(s)->synth.reset(); return noErr; }
OSStatus Reset(void* s, AudioUnitScope, AudioUnitElement) {
    auto* p = P(s); { Lock g(p->lock); p->queued = 0; } p->resetting = true; return noErr;
}

OSStatus GetPropertyInfo(void* s, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement el, UInt32* size, Boolean* writable) {
    UInt32 n = 0; Boolean w = false; bool global = true;
    switch (id) {
        case kAudioUnitProperty_ClassInfo: n = sizeof(CFPropertyListRef); w = true; break;
        case kAudioUnitProperty_ParameterList: n = scope == kAudioUnitScope_Global ? kParams * sizeof(AudioUnitParameterID) : 0; global = false; break;
        case kAudioUnitProperty_ParameterInfo:
            if (scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
            if (paramIndex(el) < 0) return kAudioUnitErr_InvalidParameter;
            n = sizeof(AudioUnitParameterInfo); global = false; break;
        case kAudioUnitProperty_Latency: case kAudioUnitProperty_TailTime: n = sizeof(Float64); break;
        case kAudioUnitProperty_SupportedNumChannels: n = (hasInput && !POLY ? 2 : 1) * sizeof(AUChannelInfo); break;
        case kAudioUnitProperty_MaximumFramesPerSlice: n = sizeof(UInt32); w = true; break;
        case kAudioUnitProperty_LastRenderError: n = sizeof(OSStatus); break;
        case kAudioUnitProperty_PresentPreset: n = sizeof(AUPreset); w = true; break;
        case kAudioUnitProperty_HostCallbacks: n = sizeof(HostCallbackInfo); w = true; break;
        case kAudioUnitProperty_CocoaUI: if (!hasPanel) return kAudioUnitErr_InvalidProperty; n = sizeof(AudioUnitCocoaViewInfo); break;
        case kAudioUnitProperty_BypassEffect:
            if (!hasInput || POLY) return kAudioUnitErr_InvalidProperty;
            n = sizeof(UInt32); w = true; break;
        case kMusicDeviceProperty_InstrumentCount:
            if (!POLY && hasInput) return kAudioUnitErr_InvalidProperty;
            n = sizeof(UInt32); break;
        case kAudioUnitProperty_ElementCount:
            if (scope > kAudioUnitScope_Output) return kAudioUnitErr_InvalidScope;
            n = sizeof(UInt32); global = false; break;
        case kAudioUnitProperty_StreamFormat: case kAudioUnitProperty_SampleRate:
        case kAudioUnitProperty_SetRenderCallback: case kAudioUnitProperty_MakeConnection: {
            global = false;
            const bool in = scope == kAudioUnitScope_Input, feed = id == kAudioUnitProperty_SetRenderCallback || id == kAudioUnitProperty_MakeConnection;
            if (!in && (feed || (scope != kAudioUnitScope_Output && scope != kAudioUnitScope_Global))) return kAudioUnitErr_InvalidScope;
            if (el != 0 || (in && !hasInput)) return kAudioUnitErr_InvalidElement;
            n = id == kAudioUnitProperty_StreamFormat ? sizeof(AudioStreamBasicDescription) : id == kAudioUnitProperty_SampleRate ? sizeof(Float64) : id == kAudioUnitProperty_SetRenderCallback ? sizeof(AURenderCallbackStruct) : sizeof(AudioUnitConnection);
            w = true; break;
        }
        default: return kAudioUnitErr_InvalidProperty;
    }
    if (global && scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    if (global && el != 0) return kAudioUnitErr_InvalidElement;
    if (size) *size = n;
    if (writable) *writable = w;
    return noErr;
}

void put(CFMutableDictionaryRef d, CFStringRef k, SInt32 v) { CFNumberRef n = CFNumberCreate(nullptr, kCFNumberSInt32Type, &v); CFDictionarySetValue(d, k, n); CFRelease(n); }
CFMutableDictionaryRef dict() { return CFDictionaryCreateMutable(nullptr, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks); }
CFStringRef str(const char* s) { return CFStringCreateWithCString(nullptr, s, kCFStringEncodingUTF8); }

CFPropertyListRef save(Plugin* p) {
    auto d = dict(), k = dict();
    put(d, CFSTR(kAUPresetVersionKey), 0); put(d, CFSTR(kAUPresetTypeKey), AU_TYPE); put(d, CFSTR(kAUPresetSubtypeKey), AU_SUBTYPE); put(d, CFSTR(kAUPresetManufacturerKey), AU_MANUFACTURER);
    CFDictionarySetValue(d, CFSTR(kAUPresetNameKey), p->preset.presetName);
    for (int i = 0; i < kParams; i++) {
        double v = p->values[i]; auto n = CFNumberCreate(nullptr, kCFNumberDoubleType, &v); auto key = str(PARAMS[i].name);
        CFDictionarySetValue(k, key, n); CFRelease(n); CFRelease(key);
    }
    CFDictionarySetValue(d, CFSTR("knobs"), k); CFRelease(k);
    auto none = CFDataCreate(nullptr, nullptr, 0); CFDictionarySetValue(d, CFSTR(kAUPresetDataKey), none); CFRelease(none);
    return d;
}
OSStatus restore(Plugin* p, CFPropertyListRef pl) {
    if (!pl || CFGetTypeID(pl) != CFDictionaryGetTypeID()) return kAudioUnitErr_InvalidPropertyValue;
    auto d = (CFDictionaryRef)pl;
    auto is = [&](CFStringRef key, SInt32 want) { auto n = (CFNumberRef)CFDictionaryGetValue(d, key); SInt32 v = 0; return n && CFGetTypeID(n) == CFNumberGetTypeID() && CFNumberGetValue(n, kCFNumberSInt32Type, &v) && v == want; };
    if (!is(CFSTR(kAUPresetTypeKey), AU_TYPE) || !is(CFSTR(kAUPresetSubtypeKey), AU_SUBTYPE) || !is(CFSTR(kAUPresetManufacturerKey), AU_MANUFACTURER)) return kAudioUnitErr_InvalidPropertyValue;
    auto k = (CFDictionaryRef)CFDictionaryGetValue(d, CFSTR("knobs"));
    if (k && CFGetTypeID(k) == CFDictionaryGetTypeID()) for (int i = 0; i < kParams; i++) {
        auto key = str(PARAMS[i].name); auto n = (CFNumberRef)CFDictionaryGetValue(k, key); CFRelease(key); double v;
        if (n && CFGetTypeID(n) == CFNumberGetTypeID() && CFNumberGetValue(n, kCFNumberDoubleType, &v) && std::isfinite(v)) p->values[i] = std::clamp((float)v, PARAMS[i].min, PARAMS[i].max);
    }
    auto name = (CFStringRef)CFDictionaryGetValue(d, CFSTR(kAUPresetNameKey));
    if (name && CFGetTypeID(name) == CFStringGetTypeID()) { CFRetain(name); CFRelease(p->preset.presetName); p->preset = { -1, name }; p->changed(kAudioUnitProperty_PresentPreset); }
    AudioUnitParameter any{ p->self, kAUParameterListener_AnyParameter, 0, 0 };
    AUParameterListenerNotify(nullptr, nullptr, &any);
    return noErr;
}

OSStatus GetProperty(void* s, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement el, void* out, UInt32* size) {
    auto* p = P(s); UInt32 need = 0; Boolean w;
    if (!size) return kAudio_ParamError;
    if (OSStatus e = GetPropertyInfo(s, id, scope, el, &need, &w)) return e;
    if (!out) { *size = need; return noErr; }
    if (*size < need) return kAudioUnitErr_InvalidPropertyValue;
    *size = need;
    switch (id) {
        case kAudioUnitProperty_ClassInfo: *(CFPropertyListRef*)out = save(p); break;
        case kAudioUnitProperty_ParameterList: for (UInt32 i = 0; i < need / sizeof(AudioUnitParameterID); i++) ((AudioUnitParameterID*)out)[i] = paramID(i); break;
        case kAudioUnitProperty_ParameterInfo: {
            const auto& k = PARAMS[paramIndex(el)]; auto& i = *(AudioUnitParameterInfo*)out;
            memset(&i, 0, sizeof i);
            strlcpy(i.name, k.label, sizeof i.name);
            i.cfNameString = str(k.label); i.unit = k.unit;
            if (k.unit == kAudioUnitParameterUnit_CustomUnit) i.unitName = str(k.unitName);
            i.minValue = k.min; i.maxValue = k.max; i.defaultValue = k.value;
            i.flags = kAudioUnitParameterFlag_IsReadable | kAudioUnitParameterFlag_IsWritable | kAudioUnitParameterFlag_HasCFNameString | kAudioUnitParameterFlag_CFNameRelease | (k.log ? kAudioUnitParameterFlag_DisplayLogarithmic : 0);
            break;
        }
        case kAudioUnitProperty_CocoaUI: return panelInfo((AudioUnitCocoaViewInfo*)out);
        case kAudioUnitProperty_Latency: *(Float64*)out = 0; break;
        case kAudioUnitProperty_TailTime: *(Float64*)out = 10; break;
        case kAudioUnitProperty_SupportedNumChannels: { auto* c = (AUChannelInfo*)out; c[0] = { (SInt16)(hasInput ? 2 : 0), 2 }; if (need > sizeof *c) c[1] = { 1, 2 }; break; }
        case kAudioUnitProperty_MaximumFramesPerSlice: *(UInt32*)out = p->maxFrames; break;
        case kAudioUnitProperty_LastRenderError: *(OSStatus*)out = p->lastError; p->lastError = noErr; break;
        case kAudioUnitProperty_PresentPreset: *(AUPreset*)out = p->preset; CFRetain(p->preset.presetName); break;
        case kAudioUnitProperty_BypassEffect: *(UInt32*)out = p->bypass; break;
        case kMusicDeviceProperty_InstrumentCount: *(UInt32*)out = 0; break;
        case kAudioUnitProperty_ElementCount: *(UInt32*)out = scope == kAudioUnitScope_Input ? hasInput : 1; break;
        case kAudioUnitProperty_StreamFormat: *(AudioStreamBasicDescription*)out = format(p->rate, scope == kAudioUnitScope_Input ? p->inCh : 2); break;
        case kAudioUnitProperty_SampleRate: *(Float64*)out = p->rate; break;
        default: return kAudioUnitErr_PropertyNotInUse; // what the host writes but does not read
    }
    return noErr;
}

OSStatus SetProperty(void* s, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement el, const void* in, UInt32 size) {
    auto* p = P(s); UInt32 need = 0; Boolean w = false;
    if (OSStatus e = GetPropertyInfo(s, id, scope, el, &need, &w)) return e;
    if (!w) return kAudioUnitErr_PropertyNotWritable;
    if (!in) {
        if (id == kAudioUnitProperty_SetRenderCallback) { p->pull = {}; return noErr; }
        if (id == kAudioUnitProperty_MakeConnection) { p->wire = {}; return noErr; }
        return id == kAudioUnitProperty_HostCallbacks ? noErr : kAudioUnitErr_InvalidPropertyValue;
    }
    if (id != kAudioUnitProperty_HostCallbacks && size < need) return kAudioUnitErr_InvalidPropertyValue;
    switch (id) {
        case kAudioUnitProperty_ClassInfo: return restore(p, *(CFPropertyListRef*)in);
        case kAudioUnitProperty_MaximumFramesPerSlice: {
            const UInt32 n = *(UInt32*)in;
            if (n == p->maxFrames) return noErr;
            if (p->synth) return kAudioUnitErr_Initialized;
            if (!n || n > 1u << 20) return kAudioUnitErr_InvalidPropertyValue;
            p->maxFrames = n; break;
        }
        case kAudioUnitProperty_PresentPreset: {
            auto a = *(AUPreset*)in;
            if (a.presetNumber >= 0 || !a.presetName) return kAudioUnitErr_InvalidPropertyValue;
            CFRetain(a.presetName); CFRelease(p->preset.presetName); p->preset = a; break;
        }
        case kAudioUnitProperty_HostCallbacks: return noErr;
        case kAudioUnitProperty_BypassEffect: p->bypass = *(UInt32*)in != 0; break;
        case kAudioUnitProperty_SampleRate: {
            const double r = *(Float64*)in;
            if (r == p->rate) return noErr;
            if (p->synth) return kAudioUnitErr_Initialized;
            if (!(r >= 1000 && r <= 1e6)) return kAudioUnitErr_FormatNotSupported;
            p->rate = r; break;
        }
        case kAudioUnitProperty_StreamFormat: {
            auto& f = *(const AudioStreamBasicDescription*)in; const bool input = scope == kAudioUnitScope_Input;
            const UInt32 now = input ? p->inCh : 2;
            if (f.mFormatID != kAudioFormatLinearPCM || !(f.mFormatFlags & kAudioFormatFlagIsFloat) || (f.mFormatFlags & kAudioFormatFlagIsBigEndian) || f.mBitsPerChannel != 32 || !(f.mSampleRate >= 1000 && f.mSampleRate <= 1e6)) return kAudioUnitErr_FormatNotSupported;
            if (f.mChannelsPerFrame > 1 && !(f.mFormatFlags & kAudioFormatFlagIsNonInterleaved)) return kAudioUnitErr_FormatNotSupported;
            if (input ? !(f.mChannelsPerFrame == 2 || (f.mChannelsPerFrame == 1 && !POLY)) : f.mChannelsPerFrame != 2) return kAudioUnitErr_FormatNotSupported;
            if (f.mSampleRate == p->rate && f.mChannelsPerFrame == now) return noErr;
            if (p->synth) return kAudioUnitErr_Initialized;
            p->rate = f.mSampleRate; if (input) p->inCh = f.mChannelsPerFrame;
            p->changed(id, scope); return noErr;
        }
        case kAudioUnitProperty_SetRenderCallback: p->pull = *(AURenderCallbackStruct*)in; p->wire = {}; return noErr;
        case kAudioUnitProperty_MakeConnection: p->wire = *(AudioUnitConnection*)in; p->pull = {}; return noErr;
    }
    p->changed(id, scope);
    return noErr;
}

OSStatus AddListener(void* s, AudioUnitPropertyID id, AudioUnitPropertyListenerProc f, void* u) { P(s)->listeners.push_back({ id, f, u }); return noErr; }
OSStatus RemoveListenerUser(void* s, AudioUnitPropertyID id, AudioUnitPropertyListenerProc f, void* u) {
    auto& l = P(s)->listeners; l.erase(std::remove_if(l.begin(), l.end(), [&](auto& x) { return x.id == id && x.proc == f && x.user == u; }), l.end()); return noErr;
}
OSStatus RemoveListener(void* s, AudioUnitPropertyID id, AudioUnitPropertyListenerProc f) {
    auto& l = P(s)->listeners; l.erase(std::remove_if(l.begin(), l.end(), [&](auto& x) { return x.id == id && x.proc == f; }), l.end()); return noErr;
}
OSStatus AddNotify(void* s, AURenderCallback f, void* u) { auto* p = P(s); Lock g(p->lock); if (p->notifies == 16) return kAudio_MemFullError; p->notify[p->notifies++] = { f, u }; return noErr; }
OSStatus RemoveNotify(void* s, AURenderCallback f, void* u) {
    auto* p = P(s); Lock g(p->lock); int n = 0;
    for (int i = 0; i < p->notifies; i++) if (p->notify[i].inputProc != f || p->notify[i].inputProcRefCon != u) p->notify[n++] = p->notify[i];
    p->notifies = n; return noErr;
}

OSStatus GetParameter(void* s, AudioUnitParameterID id, AudioUnitScope scope, AudioUnitElement, AudioUnitParameterValue* v) {
    const int i = paramIndex(id); if (i < 0) return kAudioUnitErr_InvalidParameter; if (scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    *v = P(s)->values[i]; return noErr;
}
OSStatus SetParameter(void* s, AudioUnitParameterID id, AudioUnitScope scope, AudioUnitElement, AudioUnitParameterValue v, UInt32) {
    const int i = paramIndex(id); if (i < 0) return kAudioUnitErr_InvalidParameter; if (scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    if (!std::isfinite(v)) return kAudioUnitErr_InvalidParameterValue;
    P(s)->values[i] = std::clamp(v, PARAMS[i].min, PARAMS[i].max); return noErr;
}
OSStatus Schedule(void* s, const AudioUnitParameterEvent* e, UInt32 n) {
    for (UInt32 i = 0; i < n; i++) if (OSStatus r = SetParameter(s, e[i].parameter, e[i].scope, e[i].element, e[i].eventType == kParameterEvent_Immediate ? e[i].eventValues.immediate.value : e[i].eventValues.ramp.endValue, 0)) return r;
    return noErr;
}

OSStatus process(Plugin* p, const AudioTimeStamp* ts, UInt32 n, AudioBufferList* io) {
    if (!p->synth) return kAudioUnitErr_Uninitialized;
    if (n > p->maxFrames) return kAudioUnitErr_TooManyFramesToProcess;
    if (io->mNumberBuffers != 2) return kAudioUnitErr_FormatNotSupported;
    float* in[2] = { p->inMem.data(), p->inMem.data() + p->maxFrames };
    if (hasInput) {
        struct { AudioBufferList l; AudioBuffer more; } b; b.l.mNumberBuffers = p->inCh;
        for (UInt32 c = 0; c < p->inCh; c++) b.l.mBuffers[c] = { 1, n * 4, in[c] };
        AudioUnitRenderActionFlags f = 0; OSStatus e;
        if (p->wire.sourceAudioUnit) e = AudioUnitRender(p->wire.sourceAudioUnit, &f, ts, p->wire.sourceOutputNumber, n, &b.l);
        else if (p->pull.inputProc) e = p->pull.inputProc(p->pull.inputProcRefCon, &f, ts, 0, n, &b.l);
        else e = kAudioUnitErr_NoConnection;
        if (e) return e;
        for (UInt32 c = 0; c < p->inCh; c++) {
            if (f & kAudioUnitRenderAction_OutputIsSilence) memset(in[c], 0, n * 4);
            else if (b.l.mBuffers[c].mData != in[c]) memcpy(in[c], b.l.mBuffers[c].mData, n * 4);
        }
        if (p->inCh == 1) in[1] = in[0];
    }
    float* out[2] = { p->outMem.data(), p->outMem.data() + p->maxFrames };
    auto& y = *p->synth;
    if (p->resetting.exchange(false)) y.clear();
    y.knobs(p->values);
    Midi ev[1024]; int count;
    { Lock g(p->lock); count = p->queued; std::copy(p->queue, p->queue + count, ev); p->queued = 0; }
    y.play(n, hasInput ? in : nullptr, out, ev, count);
    for (int c = 0; c < 2; c++) {
        auto& b = io->mBuffers[c]; float* src = p->bypass ? in[c] : out[c];
        if (!b.mData) b.mData = src; else memcpy(b.mData, src, n * 4);
        b.mDataByteSize = n * 4; b.mNumberChannels = 1;
    }
    return noErr;
}
OSStatus Render(void* s, AudioUnitRenderActionFlags* flags, const AudioTimeStamp* ts, UInt32 bus, UInt32 n, AudioBufferList* io) {
    auto* p = P(s);
    if (bus != 0) return kAudioUnitErr_InvalidElement;
    if (!ts || !io) return kAudio_ParamError;
    AURenderCallbackStruct cb[16]; int k;
    { Lock g(p->lock); k = p->notifies; std::copy(p->notify, p->notify + k, cb); }
    const AudioUnitRenderActionFlags base = flags ? *flags : 0;
    for (int i = 0; i < k; i++) { auto f = base | kAudioUnitRenderAction_PreRender; cb[i].inputProc(cb[i].inputProcRefCon, &f, ts, bus, n, io); }
    fenv_t env; fegetenv(&env); fesetenv(NO_DENORMALS);
    const OSStatus e = process(p, ts, n, io);
    fesetenv(&env);
    if (e) { if (!p->lastError) { p->lastError = e; } }
    else if (flags) *flags &= ~kAudioUnitRenderAction_OutputIsSilence;
    for (int i = 0; i < k; i++) { auto f = base | kAudioUnitRenderAction_PostRender | (e ? kAudioUnitRenderAction_PostRenderError : 0); cb[i].inputProc(cb[i].inputProcRefCon, &f, ts, bus, n, io); }
    return e;
}

OSStatus MIDI(void* s, UInt32 status, UInt32 a, UInt32 b, UInt32 at) { return P(s)->push({ at, (uint8_t)((status >> 4) & 15), (float)(a & 127), (float)(b & 127) }); }
OSStatus SysEx(void*, const UInt8*, UInt32) { return noErr; }
OSStatus StartNote(void* s, MusicDeviceInstrumentID, MusicDeviceGroupID, NoteInstanceID* id, UInt32 at, const MusicDeviceNoteParams* n) {
    if (!n || n->argCount < 2) return kAudio_ParamError;
    const int note = std::clamp((int)lroundf(n->mPitch), 0, 127);
    if (id) *id = note;
    return P(s)->push({ at, 9, (float)note, std::max(1.f, n->mVelocity) });
}
OSStatus StopNote(void* s, MusicDeviceGroupID, NoteInstanceID id, UInt32 at) { return P(s)->push({ at, 8, (float)id, 0 }); }

AudioComponentMethod Lookup(SInt16 sel) {
#define FN(x) (AudioComponentMethod)(void*)x
    switch (sel) {
        case kAudioUnitInitializeSelect: return FN(Initialize);
        case kAudioUnitUninitializeSelect: return FN(Uninitialize);
        case kAudioUnitGetPropertyInfoSelect: return FN(GetPropertyInfo);
        case kAudioUnitGetPropertySelect: return FN(GetProperty);
        case kAudioUnitSetPropertySelect: return FN(SetProperty);
        case kAudioUnitAddPropertyListenerSelect: return FN(AddListener);
        case kAudioUnitRemovePropertyListenerSelect: return FN(RemoveListener);
        case kAudioUnitRemovePropertyListenerWithUserDataSelect: return FN(RemoveListenerUser);
        case kAudioUnitAddRenderNotifySelect: return FN(AddNotify);
        case kAudioUnitRemoveRenderNotifySelect: return FN(RemoveNotify);
        case kAudioUnitGetParameterSelect: return FN(GetParameter);
        case kAudioUnitSetParameterSelect: return FN(SetParameter);
        case kAudioUnitScheduleParametersSelect: return FN(Schedule);
        case kAudioUnitRenderSelect: return FN(Render);
        case kAudioUnitResetSelect: return FN(Reset);
    }
    if (POLY || !hasInput) switch (sel) {
        case kMusicDeviceMIDIEventSelect: return FN(MIDI);
        case kMusicDeviceSysExSelect: return FN(SysEx);
        case kMusicDeviceStartNoteSelect: return FN(StartNote);
        case kMusicDeviceStopNoteSelect: return FN(StopNote);
    }
    return nullptr;
}
OSStatus Open(void* s, AudioComponentInstance i) { P(s)->self = i; return noErr; }
OSStatus Close(void* s) { delete P(s); return noErr; }
} // namespace

extern "C" __attribute__((visibility("default"))) void* FaustBlocksFactory(const AudioComponentDescription*) {
    auto* p = new Plugin();
    p->api = { Open, Close, Lookup, nullptr };
    return p;
}
