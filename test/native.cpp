// Runs an exported program as C++, the way the Max external does, and writes raw 32-bit floats.
// usage: native <frames> <noteOffFrame> [name=value ...]   stdin: mono input   stdout: L then R
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>
#include "faust/gui/GUI.h"
#include "faust/gui/MapUI.h"
#include "faust/gui/MidiUI.h"
#include "faust/dsp/poly-dsp.h"
#include "faust/dsp/dsp-combiner.h"
#ifdef POLY2
#include "effect.h"
#endif
<<includeIntrinsic>>
<<includeclass>>
std::list<GUI*> GUI::fGuiList;
ztimedmap GUI::gTimedZoneMap;
int main(int argc, char** argv) {
    const int N = atoi(argv[1]), off = atoi(argv[2]), B = 128;
#ifdef POLY2
    auto* poly = new mydsp_poly(new mydsp(), 8, true, true);
    dsp* d = new dsp_sequencer(poly, new effect());
#else
    dsp* d = new mydsp();
#endif
    d->init(48000);
    MapUI ui; d->buildUserInterface(&ui);
    for (int i = 3; i < argc; i++) { std::string a = argv[i]; auto e = a.find('='); ui.setParamValue(a.substr(0, e), atof(a.c_str() + e + 1)); GUI::updateAllGuis(); }
    std::vector<float> in(N, 0.f); if (fread(in.data(), 4, N, stdin)) {}
    std::vector<double> i0(in.begin(), in.end()), l(N), r(N);
    for (int n = 0; n + B <= N; n += B) {
#ifdef POLY2
        if (n == 0) poly->keyOn(0, 69, 100);
        if (n == off) poly->keyOff(0, 69, 0);
#endif
        double* ins[2] = { &i0[n], &i0[n] }; double* outs[2] = { &l[n], &r[n] };
        d->compute(B, ins, outs);
    }
    std::vector<float> o(l.begin(), l.end()); o.insert(o.end(), r.begin(), r.end());
    fwrite(o.data(), 4, o.size(), stdout);
}
