// What the sound (au.cpp) and the panel (panel.mm) both know about a patch. config.h fills these in.
#pragma once
#include <AudioToolbox/AudioToolbox.h>
#include <cstdint>

struct Knob { const char* name; const char* label; const char* face; float min, max, value; AudioUnitParameterUnit unit; const char* unitName; bool log; };
/** One block. icon: shapes split by ';', each a look (s, f, b or d) and then M/L points on a 24 x 16 grid. knobs ends with -1. */
struct Card { const char* title; uint32_t color; const char* icon; const int* knobs; bool envelope; };

// Stays the same when blocks are added or removed, so saved songs keep their automation.
inline AudioUnitParameterID idOf(const char* name) {
    uint32_t h = 2166136261u;
    for (; *name; name++) h = (h ^ (uint8_t)*name) * 16777619u;
    return h & 0x7fffffff;
}
