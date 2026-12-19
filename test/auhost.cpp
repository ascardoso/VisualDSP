// A tiny plugin host. Loads Audio Units from files, without installing them, and plays the first one.
// usage: auhost <frames> <noteOffFrame> <type> <binary> [<other type> <other binary>]   stdin: mono input   stdout: L then R, then L then R after a save/restore round trip
#include <AudioToolbox/AudioToolbox.h>
#include <dlfcn.h>
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <vector>
#define OK(x) do { OSStatus e_ = (x); if (e_) { fprintf(stderr, "line %d: error %d\n", __LINE__, (int)e_); exit(2); } } while (0)
static OSType code(const char* s) { return (OSType)s[0] << 24 | s[1] << 16 | s[2] << 8 | s[3]; }
static std::vector<float> input; static UInt32 pos;
static OSStatus feed(void*, AudioUnitRenderActionFlags*, const AudioTimeStamp*, UInt32, UInt32 n, AudioBufferList* io) {
    for (UInt32 c = 0; c < io->mNumberBuffers; c++) for (UInt32 i = 0; i < n; i++) ((float*)io->mBuffers[c].mData)[i] = input[pos + i];
    return noErr;
}
static AudioUnit load(const char* type, const char* path, OSType sub) {
    void* h = dlopen(path, RTLD_NOW); if (!h) { fprintf(stderr, "%s\n", dlerror()); exit(2); }
    auto f = (AudioComponentFactoryFunction)dlsym(h, "FaustBlocksFactory"); if (!f) exit(2);
    AudioComponentDescription d{ code(type), sub, 'TstB', 0, 0 };
    AudioUnit u; OK(AudioComponentInstanceNew(AudioComponentRegister(&d, CFSTR("test"), 1, f), &u)); return u;
}
static void start(AudioUnit u, bool effect) {
    Float64 sr = 48000; UInt32 max = 512;
    OK(AudioUnitSetProperty(u, kAudioUnitProperty_SampleRate, kAudioUnitScope_Output, 0, &sr, 8));
    OK(AudioUnitSetProperty(u, kAudioUnitProperty_MaximumFramesPerSlice, kAudioUnitScope_Global, 0, &max, 4));
    if (effect) { AURenderCallbackStruct cb{ feed, nullptr }; OK(AudioUnitSetProperty(u, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &cb, sizeof cb)); }
    OK(AudioUnitInitialize(u));
}
static void play(AudioUnit u, bool notes, UInt32 N, UInt32 off) {
    std::vector<float> l(N), r(N); pos = 0;
    const UInt32 sizes[] = { 128, 512, 37, 300 }; // hosts may change the block size at any time
    for (int k = 0; pos < N; k++) {
        const UInt32 n = std::min(sizes[k % 4], N - pos);
        if (notes && pos == 0) OK(MusicDeviceMIDIEvent(u, 0x90, 69, 100, 0));
        if (notes && off >= pos && off < pos + n) OK(MusicDeviceMIDIEvent(u, 0x80, 69, 0, off - pos));
        struct { AudioBufferList b; AudioBuffer more; } io; io.b.mNumberBuffers = 2;
        io.b.mBuffers[0] = { 1, n * 4, &l[pos] }; io.b.mBuffers[1] = { 1, n * 4, &r[pos] };
        AudioTimeStamp t{}; t.mSampleTime = pos; t.mFlags = kAudioTimeStampSampleTimeValid; AudioUnitRenderActionFlags fl = 0;
        OK(AudioUnitRender(u, &fl, &t, 0, n, &io.b)); pos += n;
    }
    fwrite(l.data(), 4, N, stdout); fwrite(r.data(), 4, N, stdout);
}
int main(int argc, char** argv) {
    const UInt32 N = atoi(argv[1]), off = atoi(argv[2]); const bool notes = argv[3][2] == 'm' && argv[3][3] == 'u', effect = !notes;
    input.resize(N); if (fread(input.data(), 4, N, stdin)) {}
    AudioUnit other = nullptr;
    if (argc > 6) { other = load(argv[5], argv[6], 'othr'); start(other, argv[5][3] == 'x'); }
    AudioUnit u = load(argv[3], argv[4], 'test'); start(u, effect);
    play(u, notes, N, off);

    // Move every knob, put the saved state back, reset: it must sound exactly as it did.
    CFPropertyListRef state; UInt32 sz = sizeof state; OK(AudioUnitGetProperty(u, kAudioUnitProperty_ClassInfo, 0, 0, &state, &sz));
    UInt32 bytes; OK(AudioUnitGetPropertyInfo(u, kAudioUnitProperty_ParameterList, 0, 0, &bytes, nullptr));
    std::vector<AudioUnitParameterID> ids(bytes / 4); OK(AudioUnitGetProperty(u, kAudioUnitProperty_ParameterList, 0, 0, ids.data(), &bytes));
    for (auto id : ids) {
        AudioUnitParameterInfo i; sz = sizeof i; OK(AudioUnitGetProperty(u, kAudioUnitProperty_ParameterInfo, 0, id, &i, &sz));
        OK(AudioUnitSetParameter(u, id, 0, 0, i.maxValue, 0)); float v; OK(AudioUnitGetParameter(u, id, 0, 0, &v)); if (v != i.maxValue) return 3;
    }
    OK(AudioUnitSetProperty(u, kAudioUnitProperty_ClassInfo, 0, 0, &state, sizeof state)); CFRelease(state);
    OK(AudioUnitUninitialize(u)); OK(AudioUnitInitialize(u));
    play(u, notes, N, off);
    OK(AudioComponentInstanceDispose(u)); if (other) OK(AudioComponentInstanceDispose(other));
}
