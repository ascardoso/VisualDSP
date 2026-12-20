// Building blocks from the NeXT MusicKit, rewritten in Faust. They come from musickit_ugs.lib in MusicKit Patcher, and
// describe the same calculations as the unit generators that ran on the NeXT's signal processor, in floating point.
// Each function notes the original's name. Coefficients are kept within the range where the filters stay stable.
export const MUSICKIT = String.raw`mk = environment {
SR = min(192000.0, max(1.0, fconstant(int fSamplingFreq, <math.h>)));
PI = 3.14159265358979323846;
time = (+(1) ~ _) - 1;
wrap(x) = x - floor(x);
inside(m) = max(0.0 - m) : min(m);
// Tables: one cycle of N points.
sineTable(i, N) = sin(2.0 * PI * float(i) / float(N));
sawTable(i, N) = sum(k, 8, sin(2.0 * PI * float(k + 1) * float(i) / float(N)) / float(k + 1)) * 0.55;
squareTable(i, N) = sum(k, 4, sin(2.0 * PI * float(2 * k + 1) * float(i) / float(N)) / float(2 * k + 1)) * 0.9;
triangleTable(i, N) = sum(k, 4, sin(2.0 * PI * float(2 * k + 1) * float(i) / float(N)) * pow(-1.0, float(k)) / float((2 * k + 1) * (2 * k + 1))) * 0.81;
phase(hz) = (+(hz / SR) : wrap) ~ _ : mem;
// OscgafiUG reads between the points of its table. OscgafUG takes the nearest point below.
oscgafi(gen, amp, hz) = amp * ((1.0 - f) * rdtable(N, gen(time, N), i) + f * rdtable(N, gen(time, N), (i + 1) % N))
with { N = 1024; x = phase(hz) * float(N); i = int(x) % N; f = wrap(x); };
oscgaf(gen, amp, hz) = amp * rdtable(N, gen(time, N), int(phase(hz) * float(N)) % N) with { N = 256; };
// TablookiUG: the input picks a place in a curve that runs from -1 to 1.
tablooki(curve, in) = (1.0 - f) * rdtable(N, table, i) + f * rdtable(N, table, min(i + 1, N - 1))
with { N = 513; table = curve(2.0 * float(time) / float(N - 1) - 1.0); x = max(0.0, min(float(N - 1), (in + 1.0) * float(N - 1) / 2.0)); i = int(x); f = x - float(i); };
softClip(x) = x - x * x * x / 3.0;
chebyshev(x) = 4.0 * x * x * x - 3.0 * x;
// OnepoleUG, OnezeroUG, Allpass1UG, BiquadUG
onepole(b0, a1) = *(b0) : + ~ *(0.0 - (a1 : inside(0.9999)));
bright(b) = onepole(c, c - 1.0) with { c = max(0.0001, min(1.0, b)); };
onezero(b0, b1) = _ <: *(b0), (mem : *(b1)) :> _;
allpass1(c0) = (_ <: *(c), mem :> _) : + ~ *(0.0 - c) with { c = c0 : inside(0.9999); };
biquad(g, a1, a2, b1, b2) = *(g) : (+ ~ (_ <: *(0.0 - p1), (mem : *(0.0 - p2)) :> _)) : _ <: _, (mem : *(b1)), (mem : mem : *(b2)) :> _
with { p2 = a2 : inside(0.9999); p1 = a1 : inside(0.9999 * (1.0 + p2)); };
// DelayUG: whole samples
delay(n) = @(max(0, min(65535, int(n))));
// How Pluck tunes its string: a delay of whole samples, and an allpass for the rest. The loop itself and the One-Zero take 1.5 samples.
tuning(hz) = n, (1.0 - f) / (1.0 + f) with { rest = max(0.2, SR / max(1.0, hz) - 1.5); n = floor(rest - 0.2); f = rest - n; };
// AsympUG: covers all but 1/251 (-48 dB) of the way to its target in t seconds
asymp(target, t) = loop ~ _ with { loop(y) = y + min(1.0, log(pow(10.0, 2.4)) / (max(0.0001, t) * SR)) * (target - y); };
ar(gate, level, a, r) = asymp(on * level, select2(on, r, a)) with { on = gate > 0; };
// DswitchUG and DswitchtUG: a for n samples after each trigger, b the rest of the time
dswitch(n, trigger, a, b) = select2(left < 0, a, b) with { left = (\(c).(select2(trigger > trigger', max(-1, c - 1), int(n)))) ~ _; };
// EnvFollowUG
follow(release) = abs : max ~ *(max(0.0, min(0.99999, release)));
// UnoiseUG has a new value for every sample, SnoiseUG for every tick of 16 samples
unoise(seed) = ((\(s).(s * 1664525 + 1013904223 + seed * (time == 0))) ~ _) / 2147483648.0;
snoise(seed) = unoise(seed) : (\(h, x).(select2(time % 16 == 0, h, x))) ~ _;
};
`;
