// The plugin's own window: one card per block, drawn with macOS's native tools.
// It talks to the plugin only through the Audio Unit API, as a host would.
#import <Cocoa/Cocoa.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AudioUnit/AUCocoaUIView.h>
#include <algorithm>
#include <cmath>
#include <vector>
#include "config.h"

// Objective-C class names are shared by everything in the host, so each plugin needs its own.
#define JOIN_(a, b) a##b
#define JOIN(a, b) JOIN_(a, b)
#define FBKnob JOIN(FaustBlocksKnob_, PANEL_ID)
#define FBKeys JOIN(FaustBlocksKeys_, PANEL_ID)
#define FBPanel JOIN(FaustBlocksPanel_, PANEL_ID)
#define FBFactory JOIN(FaustBlocksFactory_, PANEL_ID)

namespace {
constexpr CGFloat kCellW = 64, kCellH = 84, kPad = 12, kGap = 8, kHead = 26, kCurve = 104, kTop = 40, kKeysH = 76;
constexpr int kAcross = 8;

NSColor* rgb(uint32_t c, CGFloat a = 1) { return [NSColor colorWithSRGBRed:(c >> 16 & 255) / 255.0 green:(c >> 8 & 255) / 255.0 blue:(c & 255) / 255.0 alpha:a]; }
NSColor* const_(uint32_t c) { return rgb(c); }
#define BG const_(0x1b1e22)
#define CARD const_(0x2d3238)
#define LINE const_(0x3d444c)
#define TEXT const_(0xe6e8ea)
#define DIM const_(0xa3abb3)

void text(NSString* s, NSRect r, CGFloat size, NSFontWeight w, NSColor* c, NSTextAlignment a) {
    auto* p = [NSMutableParagraphStyle new]; p.alignment = a; p.lineBreakMode = NSLineBreakByTruncatingTail;
    [s drawInRect:r withAttributes:@{ NSFontAttributeName: [NSFont monospacedDigitSystemFontOfSize:size weight:w], NSForegroundColorAttributeName: c, NSParagraphStyleAttributeName: p }];
}
CGFloat widthOf(NSString* s, CGFloat size, NSFontWeight w) { return ceil([s sizeWithAttributes:@{ NSFontAttributeName: [NSFont monospacedDigitSystemFontOfSize:size weight:w] }].width); }

// Where a value sits on its knob, 0 to 1. The same curve as the sliders in the app.
float floorOf(const Knob& k) { return k.log ? std::max({ k.min, 0.001f, k.min != 0 ? k.min : k.max / 1e4f }) : k.min; }
float toPos(const Knob& k, float v) {
    const float lo = floorOf(k), p = k.log ? std::log(std::max(v, lo) / lo) / std::log(k.max / lo) : (v - k.min) / (k.max - k.min);
    return std::clamp(p, 0.f, 1.f);
}
float fromPos(const Knob& k, float p) {
    const float lo = floorOf(k);
    return std::clamp(k.log ? (p <= 0 ? k.min : lo * std::pow(k.max / lo, p)) : k.min + p * (k.max - k.min), k.min, k.max);
}
NSString* shown(const Knob& k, float v) {
    const float a = std::fabs(v);
    NSString* s = [NSString stringWithFormat:a >= 1000 ? @"%.0f" : a >= 100 ? @"%.1f" : a >= 10 ? @"%.2f" : @"%.3f", v];
    if ([s containsString:@"."]) { while ([s hasSuffix:@"0"]) s = [s substringToIndex:s.length - 1]; if ([s hasSuffix:@"."]) s = [s substringToIndex:s.length - 1]; }
    if ([s isEqual:@"-0"]) s = @"0";
    return *k.unitName ? [NSString stringWithFormat:@"%@ %s", s, k.unitName] : s;
}
void drawIcon(const char* s, NSPoint at, NSColor* c) {
    [c set];
    while (*s) {
        const char look = *s++; auto* b = [NSBezierPath bezierPath];
        b.lineWidth = 1.6; b.lineCapStyle = NSLineCapStyleRound; b.lineJoinStyle = NSLineJoinStyleRound;
        while (*s == 'M' || *s == 'L') {
            const bool move = *s++ == 'M'; char* e; const CGFloat x = strtod(s, &e); const CGFloat y = strtod(e, &e); s = e;
            const NSPoint p = NSMakePoint(at.x + x, at.y + y);
            if (move) [b moveToPoint:p]; else [b lineToPoint:p];
        }
        if (look == 'd') { const CGFloat dash[] = { 1, 3 }; [b setLineDash:dash count:2 phase:0]; }
        if (look == 'f' || look == 'b') [b fill];
        if (look != 'f') [b stroke];
        if (*s == ';') s++; else break;
    }
}
int count(const Card& c) { int n = 0; while (c.knobs[n] >= 0) n++; return n; }
} // namespace

@interface FBKnob : NSView
@property (nonatomic) float value;
- (instancetype)initWithUnit:(AudioUnit)u index:(int)i color:(NSColor*)c;
- (BOOL)poll;
@end
@implementation FBKnob { AudioUnit _unit; int _i; NSColor* _color; float _pos; BOOL _dragging; NSPoint _last; }
- (instancetype)initWithUnit:(AudioUnit)u index:(int)i color:(NSColor*)c {
    if ((self = [super initWithFrame:NSMakeRect(0, 0, kCellW, kCellH)])) {
        _unit = u; _i = i; _color = c; _value = NAN; [self poll];
        self.toolTip = [NSString stringWithFormat:@"%s. Drag up or down, Shift for fine steps, double-click to reset.", PARAMS[i].label];
    }
    return self;
}
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent*)e { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
/** Hosts may move a knob without telling anyone, so the panel looks at the value instead of waiting to be told. */
- (BOOL)poll {
    float v;
    if (AudioUnitGetParameter(_unit, idOf(PARAMS[_i].name), kAudioUnitScope_Global, 0, &v) || v == _value) return NO;
    _value = v; if (!_dragging) _pos = toPos(PARAMS[_i], v);
    self.needsDisplay = YES; return YES;
}
- (void)tell:(AudioUnitEventType)type {
    AudioUnitEvent e{}; e.mEventType = type; e.mArgument.mParameter = { _unit, idOf(PARAMS[_i].name), kAudioUnitScope_Global, 0 };
    AUEventListenerNotify(nullptr, nullptr, &e);
}
- (void)send:(float)v {
    const AudioUnitParameter p{ _unit, idOf(PARAMS[_i].name), kAudioUnitScope_Global, 0 };
    AUParameterSet(nullptr, nullptr, &p, v, 0);
    if ([self poll]) self.superview.needsDisplay = YES; // an envelope's curve follows its knobs
}
- (void)once:(float)v { [self tell:kAudioUnitEvent_BeginParameterChangeGesture]; [self send:v]; [self tell:kAudioUnitEvent_EndParameterChangeGesture]; }
- (void)mouseDown:(NSEvent*)e {
    if (e.clickCount == 2) { [self once:PARAMS[_i].value]; return; }
    _pos = toPos(PARAMS[_i], _value); _dragging = YES; _last = e.locationInWindow; [self tell:kAudioUnitEvent_BeginParameterChangeGesture];
}
- (void)mouseDragged:(NSEvent*)e {
    if (!_dragging) return;
    // Follow the pointer. At the edge of the screen it stops, but the mouse still reports how far it moved.
    const NSPoint p = e.locationInWindow; CGFloat dx = p.x - _last.x, dy = p.y - _last.y; _last = p;
    if (dx == 0) dx = e.deltaX; if (dy == 0) dy = -e.deltaY;
    _pos = std::clamp(_pos + (float)(dx + dy) / (e.modifierFlags & NSEventModifierFlagShift ? 1700.f : 170.f), 0.f, 1.f);
    [self send:fromPos(PARAMS[_i], _pos)];
}
- (void)mouseUp:(NSEvent*)e { if (_dragging) { _dragging = NO; [self tell:kAudioUnitEvent_EndParameterChangeGesture]; } }
- (void)viewWillMoveToWindow:(NSWindow*)w { if (!w) [self mouseUp:nil]; [super viewWillMoveToWindow:w]; }
- (void)scrollWheel:(NSEvent*)e {
    if (_dragging || e.scrollingDeltaY == 0) return;
    const float by = e.scrollingDeltaY * (e.directionInvertedFromDevice ? -1 : 1) / (e.hasPreciseScrollingDeltas ? 500.f : 50.f);
    [self once:fromPos(PARAMS[_i], std::clamp(toPos(PARAMS[_i], _value) + by, 0.f, 1.f))];
}
- (void)drawRect:(NSRect)r {
    const Knob& k = PARAMS[_i]; const CGFloat R = 19, cx = kCellW / 2, cy = 26;
    auto at = [&](CGFloat p, CGFloat rad) { const CGFloat a = (p * 270 - 135) * M_PI / 180; return NSMakePoint(cx + rad * sin(a), cy - rad * cos(a)); };
    auto arc = [&](CGFloat a, CGFloat b, NSColor* c) {
        auto* path = [NSBezierPath bezierPath]; path.lineWidth = 3.5; path.lineCapStyle = NSLineCapStyleRound;
        for (int i = 0; i <= 48; i++) { const NSPoint p = at(a + (b - a) * i / 48, R); if (i) [path lineToPoint:p]; else [path moveToPoint:p]; }
        [c set]; [path stroke];
    };
    const CGFloat pos = toPos(k, _value), zero = k.min < 0 && k.max > 0 ? toPos(k, 0) : 0;
    arc(0, 1, LINE);
    if (std::fabs(pos - zero) > 0.002) arc(zero, pos, _color);
    [BG set]; [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(cx - 13, cy - 13, 26, 26)] fill];
    auto* hand = [NSBezierPath bezierPath]; hand.lineWidth = 2.5; hand.lineCapStyle = NSLineCapStyleRound;
    [hand moveToPoint:at(pos, 4)]; [hand lineToPoint:at(pos, 10.5)]; [TEXT set]; [hand stroke];
    text(@(k.face), NSMakeRect(0, 49, kCellW, 15), 11, NSFontWeightRegular, TEXT, NSTextAlignmentCenter);
    text(shown(k, _value), NSMakeRect(0, 64, kCellW, 15), 11, NSFontWeightRegular, DIM, NSTextAlignmentCenter);
}
- (BOOL)isAccessibilityElement { return YES; }
- (NSAccessibilityRole)accessibilityRole { return NSAccessibilitySliderRole; }
- (NSString*)accessibilityLabel { return @(PARAMS[_i].label); }
- (id)accessibilityValue { return shown(PARAMS[_i], _value); }
- (BOOL)accessibilityPerformIncrement { [self once:fromPos(PARAMS[_i], std::min(1.f, toPos(PARAMS[_i], _value) + 0.05f))]; return YES; }
- (BOOL)accessibilityPerformDecrement { [self once:fromPos(PARAMS[_i], std::max(0.f, toPos(PARAMS[_i], _value) - 0.05f))]; return YES; }
@end

@interface FBKeys : NSView
- (instancetype)initWithUnit:(AudioUnit)u frame:(NSRect)r;
@end
@implementation FBKeys { AudioUnit _unit; int _down, _first, _whites; }
static const int kWhite[] = { 0, 2, 4, 5, 7, 9, 11 };
- (instancetype)initWithUnit:(AudioUnit)u frame:(NSRect)r {
    if ((self = [super initWithFrame:r])) {
        _unit = u; _down = -1; _whites = std::clamp((int)lround(r.size.width / 23), 8, 52);
        _first = std::clamp(60 - 12 * (int)lround((_whites / 7.0 - 1) / 2), 24, 60); // whole octaves, middle C near the centre
    }
    return self;
}
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent*)e { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (int)white:(int)i { return _first + i / 7 * 12 + kWhite[i % 7]; }
- (NSRect)blackAfter:(int)i { const CGFloat w = self.bounds.size.width / _whites; return NSMakeRect((i + 1) * w - w * 0.3, 0, w * 0.6, self.bounds.size.height * 0.6); }
- (BOOL)hasBlack:(int)i { const int s = i % 7; return s != 2 && s != 6 && i + 1 < _whites; }
- (int)noteAt:(NSPoint)p {
    if (!NSPointInRect(p, self.bounds)) return -1;
    for (int i = 0; i < _whites; i++) if ([self hasBlack:i] && NSPointInRect(p, [self blackAfter:i])) return [self white:i] + 1;
    return [self white:std::min(_whites - 1, (int)(p.x / self.bounds.size.width * _whites))];
}
- (void)play:(int)n at:(NSPoint)p {
    if (n == _down) return;
    if (_down >= 0) MusicDeviceMIDIEvent(_unit, 0x80, _down, 0, 0);
    // Lower on the key is louder, as on most on-screen keyboards.
    if (n >= 0) MusicDeviceMIDIEvent(_unit, 0x90, n, std::clamp((int)(50 + 77 * p.y / self.bounds.size.height), 1, 127), 0);
    _down = n; self.needsDisplay = YES;
}
- (void)mouseDown:(NSEvent*)e { const NSPoint p = [self convertPoint:e.locationInWindow fromView:nil]; [self play:[self noteAt:p] at:p]; }
- (void)mouseDragged:(NSEvent*)e { [self mouseDown:e]; }
- (void)mouseUp:(NSEvent*)e { [self play:-1 at:NSZeroPoint]; }
- (void)viewWillMoveToWindow:(NSWindow*)w { if (!w) [self play:-1 at:NSZeroPoint]; [super viewWillMoveToWindow:w]; }
- (void)drawRect:(NSRect)r {
    const CGFloat w = self.bounds.size.width / _whites, h = self.bounds.size.height;
    for (int i = 0; i < _whites; i++) {
        [(_down == [self white:i] ? rgb(0xe3b04b) : rgb(0xd9dbdd)) set];
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(i * w + 0.5, -4, w - 1, h + 4) xRadius:3 yRadius:3] fill];
        if (i % 7 == 0) text([NSString stringWithFormat:@"C%d", [self white:i] / 12 - 1], NSMakeRect(i * w, h - 16, w, 13), 9, NSFontWeightRegular, rgb(0x5b636b), NSTextAlignmentCenter);
    }
    for (int i = 0; i < _whites; i++) if ([self hasBlack:i]) {
        [(_down == [self white:i] + 1 ? rgb(0xe3b04b) : BG) set];
        const NSRect b = [self blackAfter:i];
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(b.origin.x, -4, b.size.width, b.size.height + 4) xRadius:2 yRadius:2] fill];
    }
}
- (BOOL)isAccessibilityElement { return YES; }
- (NSAccessibilityRole)accessibilityRole { return NSAccessibilityGroupRole; }
- (NSString*)accessibilityLabel { return @"Keyboard"; }
@end

@interface FBPanel : NSView
- (instancetype)initWithUnit:(AudioUnit)u;
@end
@implementation FBPanel { std::vector<NSRect> _cards; NSMutableArray<FBKnob*>* _knobs; std::vector<FBKnob*> _byParam; NSTimer* _timer; }
- (instancetype)initWithUnit:(AudioUnit)u {
    const int n = sizeof CARDS / sizeof *CARDS - 1; // the last entry is a terminator
    std::vector<CGFloat> want(n); CGFloat widest = 300, rowH = 0;
    for (int i = 0; i < n; i++) {
        const int k = count(CARDS[i]), across = std::min(k, kAcross);
        want[i] = std::max(across * kCellW + (CARDS[i].envelope ? kCurve : 0) + 12, widthOf(@(CARDS[i].title), 12, NSFontWeightSemibold) + 56);
        widest = std::max(widest, want[i]); rowH = std::max(rowH, kHead + 8 + kCellH * ((k + kAcross - 1) / kAcross));
    }
    // Fill rows like text. Big patches get a wider panel before they get a taller one.
    std::vector<int> row(n); CGFloat used = 0; int rows = 0;
    auto fill = [&](CGFloat room) {
        CGFloat x = 0; rows = n ? 1 : 0; used = 0;
        for (int i = 0; i < n; i++) {
            if (x > 0 && x + kGap + want[i] > room) { rows++; x = 0; }
            x += (x > 0 ? kGap : 0) + want[i]; row[i] = rows - 1; used = std::max(used, x);
        }
        return rows;
    };
    CGFloat room = 0;
    for (CGFloat w : { 720., 880., 1060., 1240. }) { room = std::max(w, widest); if (fill(room) * (rowH + kGap) < 520) break; }
    // The narrowest panel with that many rows has the most even ones.
    for (const int best = fill(room); room - 4 >= widest && fill(room - 4) == best;) room -= 4;
    fill(room);
    used = std::max(used, widest);
    const CGFloat keysY = kTop + rows * (rowH + kGap) + 4, height = keysY + (POLY ? kKeysH + kPad : kPad - kGap - 4);
    if (!(self = [super initWithFrame:NSMakeRect(0, 0, used + 2 * kPad, height)])) return nil;
    _knobs = [NSMutableArray new]; _byParam.assign(sizeof PARAMS / sizeof *PARAMS, nil); _cards.resize(n);
    for (int a = 0, b; a < n; a = b) {
        CGFloat sum = 0; for (b = a; b < n && row[b] == row[a]; b++) sum += want[b] + (b > a ? kGap : 0);
        const CGFloat slack = used - sum, extra = b < n || slack < used * 0.35 ? slack / (b - a) : 0; CGFloat x = kPad;
        for (int i = a; i < b; i++) {
            _cards[i] = NSMakeRect(x, kTop + row[i] * (rowH + kGap), want[i] + extra, rowH); x += want[i] + extra + kGap;
            const int k = count(CARDS[i]), across = std::min(k, kAcross);
            const CGFloat spare = _cards[i].size.width - across * kCellW, left = _cards[i].origin.x + (CARDS[i].envelope ? spare - 6 : spare / 2);
            for (int j = 0; j < k; j++) {
                auto* v = [[FBKnob alloc] initWithUnit:u index:CARDS[i].knobs[j] color:rgb(CARDS[i].color)];
                v.frameOrigin = NSMakePoint(round(left + j % kAcross * kCellW), _cards[i].origin.y + kHead + 4 + j / kAcross * kCellH);
                [self addSubview:v]; [_knobs addObject:v]; _byParam[CARDS[i].knobs[j]] = v;
            }
        }
    }
    if (POLY) [self addSubview:[[FBKeys alloc] initWithUnit:u frame:NSMakeRect(kPad, keysY, used, kKeysH)]];
    return self;
}
- (BOOL)isFlipped { return YES; }
- (BOOL)isOpaque { return YES; }
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    [_timer invalidate]; _timer = nil;
    if (!self.window) return;
    __weak FBPanel* weak = self;
    _timer = [NSTimer timerWithTimeInterval:1 / 30.0 repeats:YES block:^(NSTimer* t) { FBPanel* me = weak; if (me) [me poll]; else [t invalidate]; }];
    [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
}
- (void)poll { BOOL moved = NO; for (FBKnob* k in _knobs) moved |= [k poll]; if (moved) self.needsDisplay = YES; }
- (void)dealloc { [_timer invalidate]; }
- (void)drawRect:(NSRect)r {
    [BG set]; NSRectFill(self.bounds);
    const CGFloat w = self.bounds.size.width;
    text(@(PANEL_TITLE), NSMakeRect(kPad, 11, w - 2 * kPad - 90, 20), 15, NSFontWeightSemibold, TEXT, NSTextAlignmentLeft);
    text(@"Faust Blocks", NSMakeRect(w - kPad - 90, 14, 90, 16), 11, NSFontWeightRegular, DIM, NSTextAlignmentRight);
    for (size_t i = 0; i < _cards.size(); i++) {
        const NSRect c = _cards[i]; const Card& card = CARDS[i]; NSColor* color = rgb(card.color);
        auto* b = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(c, 0.5, 0.5) xRadius:7 yRadius:7];
        [CARD set]; [b fill]; [LINE set]; [b stroke];
        NSRectFill(NSMakeRect(c.origin.x + 1, c.origin.y + kHead, c.size.width - 2, 1));
        text(@(card.title), NSMakeRect(c.origin.x + 10, c.origin.y + 5, c.size.width - 48, 17), 12, NSFontWeightSemibold, color, NSTextAlignmentLeft);
        drawIcon(card.icon, NSMakePoint(NSMaxX(c) - 33, c.origin.y + 5), color);
        if (card.envelope) [self curve:card in:NSMakeRect(c.origin.x + 14, c.origin.y + kHead + 14, c.size.width - 4 * kCellW - 28, 56) color:color];
    }
}
/** Attack, decay, sustain, release. Widths follow the knobs, so short times stay visible. */
- (void)curve:(const Card&)card in:(NSRect)r color:(NSColor*)color {
    float p[4]; for (int i = 0; i < 4; i++) p[i] = toPos(PARAMS[card.knobs[i]], _byParam[card.knobs[i]].value);
    const CGFloat u = r.size.width / 3.5, x0 = r.origin.x, bottom = NSMaxY(r), h = r.size.height, level = bottom - h * p[2];
    const CGFloat a = x0 + u * p[0], d = a + u * p[1], s = d + u * 0.5, e = s + u * p[3];
    auto* b = [NSBezierPath bezierPath]; b.lineWidth = 1.8; b.lineJoinStyle = NSLineJoinStyleRound; b.lineCapStyle = NSLineCapStyleRound;
    [b moveToPoint:NSMakePoint(x0, bottom)]; [b lineToPoint:NSMakePoint(a, bottom - h)];
    [b curveToPoint:NSMakePoint(d, level) controlPoint1:NSMakePoint(a + (d - a) * 0.25, level) controlPoint2:NSMakePoint(a + (d - a) * 0.5, level)];
    [b lineToPoint:NSMakePoint(s, level)];
    [b curveToPoint:NSMakePoint(e, bottom) controlPoint1:NSMakePoint(s + (e - s) * 0.25, bottom) controlPoint2:NSMakePoint(s + (e - s) * 0.5, bottom)];
    auto* under = [b copy]; [under lineToPoint:NSMakePoint(x0, bottom)]; [[color colorWithAlphaComponent:0.16] set]; [under fill];
    [color set]; [b stroke];
}
@end

@interface FBFactory : NSObject <AUCocoaUIBase>
@end
@implementation FBFactory
- (unsigned)interfaceVersion { return 0; }
- (NSString*)description { return @(PANEL_TITLE); }
- (NSView*)uiViewForAudioUnit:(AudioUnit)u withSize:(NSSize)size {
    auto* panel = [[FBPanel alloc] initWithUnit:u];
    if (panel.frame.size.height <= 820) return panel;
    auto* scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 0, panel.frame.size.width + 16, 820)];
    scroll.hasVerticalScroller = YES; scroll.backgroundColor = BG; scroll.documentView = panel;
    [panel scrollPoint:NSZeroPoint];
    return scroll;
}
@end
