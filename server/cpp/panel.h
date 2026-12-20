// What the sound (synth.h), the panel (panel.mm) and each plugin format know about a patch. config.h fills these in.
#pragma once
#include <AudioToolbox/AudioToolbox.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>

struct Knob { const char* name; const char* label; const char* face; float min, max, value; AudioUnitParameterUnit unit; const char* unitName; bool log; };
/** One block. icon: shapes split by ';', each a look (s, f, b or d) and then M/L points on a 24 x 16 grid. knobs ends with -1. */
struct Card { const char* title; uint32_t color; const char* icon; const int* knobs; bool envelope; };

// Stays the same when blocks are added or removed, so saved songs keep their automation.
inline uint32_t idOf(const char* name) {
    uint32_t h = 2166136261u;
    for (; *name; name++) h = (h ^ (uint8_t)*name) * 16777619u;
    return h & 0x7fffffff;
}

// Where a value sits on its knob, 0 to 1, and back. The same curve as the sliders in the app.
inline double floorOf(const Knob& k) { return k.log ? std::max({ (double)k.min, 0.001, k.min != 0 ? (double)k.min : k.max / 1e4 }) : k.min; }
inline double toPos(const Knob& k, double v) {
    const double lo = floorOf(k), p = k.log ? std::log(std::max(v, lo) / lo) / std::log(k.max / lo) : (v - k.min) / (k.max - k.min);
    return std::clamp(p, 0., 1.);
}
inline float fromPos(const Knob& k, double p) {
    const double lo = floorOf(k);
    return p >= 1 ? k.max : std::clamp((float)(k.log ? (p <= 0 ? k.min : lo * std::pow(k.max / lo, p)) : k.min + p * (k.max - k.min)), k.min, k.max);
}
/** The value as people read it, without its unit. */
inline std::string shownValue(float v) {
    const float a = std::fabs(v); char s[64];
    snprintf(s, sizeof s, a >= 1000 ? "%.0f" : a >= 100 ? "%.1f" : a >= 10 ? "%.2f" : "%.3f", v);
    std::string o = s;
    if (o.find('.') != o.npos) { o.erase(o.find_last_not_of('0') + 1); if (o.back() == '.') o.pop_back(); }
    return o == "-0" ? "0" : o;
}

/** How the panel reaches the plugin it belongs to. Each plugin format has its own. Knobs go by their place in PARAMS. */
struct Host {
    virtual ~Host() = default;
    virtual float get(int knob) = 0;
    virtual void begin(int knob) = 0;
    virtual void set(int knob, float value) = 0;
    virtual void end(int knob) = 0;
    virtual void key(int note, int velocity) = 0; // velocity 0 lets go
};
#ifdef __OBJC__
@class NSView;
NSView* makePanel(std::shared_ptr<Host> host);
#endif
