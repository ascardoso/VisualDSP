// The sound of an exported patch: voices, notes and knobs around the Faust code. Shared by every plugin format.
// config.h, voice.h and (for synths) effect.h are generated for each patch.
#pragma once
#include <os/lock.h>
#include <algorithm>
#include <atomic>
#include <cctype>
#include <cfenv>
#include <cmath>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
#include "config.h"
#include "faust/dsp/dsp.h"
#include "faust/gui/DecoratorUI.h"
#include "faust/gui/meta.h"
#include "voice.h"
#if POLY
#include "effect.h"
#endif

#ifdef __x86_64__
#define NO_DENORMALS FE_DFL_DISABLE_SSE_DENORMS_ENV
#else
#define NO_DENORMALS FE_DFL_DISABLE_DENORMS_ENV
#endif

namespace {
constexpr int kParams = sizeof(PARAMS) / sizeof(PARAMS[0]) - 1; // the last entry is a terminator
constexpr int kVoices = POLY ? 8 : 1;
constexpr float kQuiet = 1e-5f;

constexpr bool hasInput = USES_INPUT, hasPanel = POLY || kParams > 0;

std::string plain(const char* s) {
    std::string o;
    for (; *s; s++) o += isalnum((unsigned char)*s) ? (char)tolower(*s) : '_';
    return o;
}
int paramIndex(uint32_t id) {
    for (int i = 0; i < kParams; i++) if (idOf(PARAMS[i].name) == id) return i;
    return -1;
}

/** Finds where the Faust code keeps each knob. */
struct Zones : GenericUI {
    std::vector<std::pair<int, FAUSTFLOAT*>> knobs;
    FAUSTFLOAT *freq = nullptr, *gain = nullptr, *gate = nullptr;
    void add(const char* label, FAUSTFLOAT* z) {
        const std::string l = plain(label);
        if (POLY && l == "freq") { freq = z; return; }
        if (POLY && l == "gain") { gain = z; return; }
        if (POLY && l == "gate") { gate = z; return; }
        for (int i = 0; i < kParams; i++) if (plain(PARAMS[i].name) == l) knobs.push_back({ i, z });
    }
    void addButton(const char* l, FAUSTFLOAT* z) override { add(l, z); }
    void addCheckButton(const char* l, FAUSTFLOAT* z) override { add(l, z); }
    void addVerticalSlider(const char* l, FAUSTFLOAT* z, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT) override { add(l, z); }
    void addHorizontalSlider(const char* l, FAUSTFLOAT* z, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT) override { add(l, z); }
    void addNumEntry(const char* l, FAUSTFLOAT* z, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT, FAUSTFLOAT) override { add(l, z); }
    void set(const std::atomic<float>* v) { for (auto& k : knobs) *k.second = v[k.first].load(std::memory_order_relaxed); }
};

struct Part {
    std::unique_ptr<dsp> d;
    Zones z;
    Part(dsp* p, double rate) : d(p) { d->init((int)lround(rate)); d->buildUserInterface(&z); }
    /** Feeds `in` (null = silence) and writes two channels, whatever the program's own count is. */
    void run(int n, float* const* in, float* silence, float* const* out, float* spare) {
        float *i[16], *o[16];
        for (int c = 0; c < std::min(16, d->getNumInputs()); c++) i[c] = in && c < 2 ? in[c] : silence;
        for (int c = 0; c < std::min(16, d->getNumOutputs()); c++) o[c] = c < 2 ? out[c] : spare;
        d->compute(n, i, o);
        if (d->getNumOutputs() == 1) memcpy(out[1], out[0], n * sizeof(float));
    }
};

struct Voice : Part {
    using Part::Part;
    bool on = false, held = false, pedal = false;
    float note = 0; uint64_t age = 0; int quiet = 0;
};

struct Midi { UInt32 at; uint8_t kind; float a, b; };   // kind: MIDI status nibble

struct Synth {
    std::vector<std::unique_ptr<Voice>> voices;
    std::unique_ptr<Part> shared;
    std::vector<float> mem;
    float *silence, *spare, *tmp[2], *mix[2];
    double rate; uint64_t clock = 0; float bend = 0; bool sustain = false;

    Synth(double r, UInt32 maxFrames) : mem((size_t)maxFrames * 6, 0.f), rate(r) {
        float* p = mem.data();
        silence = p; spare = p + maxFrames;
        tmp[0] = p + maxFrames * 2; tmp[1] = p + maxFrames * 3; mix[0] = p + maxFrames * 4; mix[1] = p + maxFrames * 5;
        for (int i = 0; i < kVoices; i++) voices.push_back(std::make_unique<Voice>(new mydsp(), r));
#if POLY
        shared = std::make_unique<Part>(new effect(), r);
#endif
    }
    void clear() {
        for (auto& v : voices) { v->d->instanceClear(); v->on = v->held = v->pedal = false; if (v->z.gate) *v->z.gate = 0; }
        if (shared) shared->d->instanceClear();
        bend = 0; sustain = false;
    }
    void knobs(const std::atomic<float>* v) { for (auto& x : voices) x->z.set(v); if (shared) shared->z.set(v); }
    void tune(Voice& v) { if (v.z.freq) *v.z.freq = 440.f * std::exp2((v.note + bend - 69.f) / 12.f); }
    void release(Voice& v) { v.held = v.pedal = false; v.quiet = 0; if (v.z.gate) *v.z.gate = 0; }
    void noteOn(float note, float vel, float* const* in) {
        Voice* v = nullptr;
        auto better = [](Voice* a, Voice* b) { // free, then released, then oldest
            auto rank = [](Voice* x) { return !x->on ? 0 : !x->held && !x->pedal ? 1 : 2; };
            return rank(a) != rank(b) ? rank(a) < rank(b) : a->age < b->age;
        };
        for (auto& x : voices) if (!v || better(x.get(), v)) v = x.get();
        if (v->on) { release(*v); v->run(1, in, silence, tmp, spare); }  // the envelope must see the gate fall
        v->on = v->held = true; v->pedal = false; v->note = note; v->age = ++clock; v->quiet = 0;
        tune(*v);
        if (v->z.gain) *v->z.gain = vel / 127.f;
        if (v->z.gate) *v->z.gate = 1;
    }
    void noteOff(float note) {
        for (auto& v : voices) if (v->held && v->note == note) { if (sustain) { v->held = false; v->pedal = true; } else release(*v); }
    }
    void midi(const Midi& e, float* const* in) {
        switch (e.kind) {
            case 0x9: if (e.b > 0) noteOn(e.a, e.b, in); else noteOff(e.a); break;
            case 0x8: noteOff(e.a); break;
            case 0xE: bend = ((e.a + e.b * 128.f) / 8192.f - 1.f) * 2.f; for (auto& v : voices) if (v->on) tune(*v); break;
            case 0xB:
                if (e.a == 64) { sustain = e.b >= 64; if (!sustain) for (auto& v : voices) if (v->pedal) release(*v); }
                else if (e.a == 120) { for (auto& v : voices) { v->d->instanceClear(); release(*v); v->on = false; } }
                else if (e.a == 123) { for (auto& v : voices) if (v->on) release(*v); }
                break;
        }
    }
    void run(int n, float* const* in, float* const* out) {
        if (!POLY) { voices[0]->run(n, in, silence, out, spare); return; }
        for (int c = 0; c < 2; c++) memset(mix[c], 0, n * sizeof(float));
        for (auto& v : voices) {
            if (!v->on) continue;
            v->run(n, in, silence, tmp, spare);
            float peak = 0;
            for (int c = 0; c < 2; c++) for (int i = 0; i < n; i++) { mix[c][i] += tmp[c][i]; peak = std::max(peak, std::fabs(tmp[c][i])); }
            if (v->held || v->pedal) continue;
            v->quiet = peak < kQuiet ? v->quiet + n : 0;
            if (v->quiet > rate * 0.1) { v->on = false; v->d->instanceClear(); }
        }
        shared->run(n, mix, silence, out, spare);
    }
    /** One block of sound, with its notes at the right sample. in may be null. */
    void play(int n, float* const* in, float* const* out, Midi* ev, int count) {
        // Insertion sort: short, already nearly in order, keeps equal times in order, allocates nothing.
        for (int i = 1; i < count; i++) { Midi e = ev[i]; int j = i; for (; j > 0 && ev[j - 1].at > e.at; j--) ev[j] = ev[j - 1]; ev[j] = e; }
        int at = 0;
        for (int i = 0; i <= count; i++) {
            const int to = i < count ? std::min((int)ev[i].at, n) : n;
            float *ip[2] = { in ? in[0] + at : nullptr, in ? in[1] + at : nullptr }, *op[2] = { out[0] + at, out[1] + at };
            if (to > at) { run(to - at, in ? ip : nullptr, op); at = to; }
            if (i == count) break;
            const int now = std::max(0, std::min(at, n - 1)); float* ep[2] = { in ? in[0] + now : nullptr, in ? in[1] + now : nullptr };
            midi(ev[i], in ? ep : nullptr);
        }
    }
};

struct Lock { os_unfair_lock_t l; explicit Lock(os_unfair_lock& x) : l(&x) { os_unfair_lock_lock(l); } ~Lock() { os_unfair_lock_unlock(l); } };
} // namespace
