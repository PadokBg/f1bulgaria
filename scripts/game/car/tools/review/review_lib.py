# SPDX-License-Identifier: GPL-3.0-or-later
"""P26 review renders: the pure-Python half (no bpy, no numpy), shared by the Blender script (review_eevee.py), the
sheet / metric script (review_sheets.py, system Python + PIL) and the tests (test_review.py).

- Palettes: every car the review shows is resolved here into ONE shape - the p26/registry.py PALETTES entry shape
  (8 region slots + 8 tyre zones + trim / glass / lights / metal) plus the review extras (inks, marks switch, number,
  name, source). Padok is registry "C" (the frozen palette C, W1); a rival comes from registry PALETTES when that has
  the rival's key, else from the build's design.json livery.palettes, with the spec 4.6 defaults for any slot the design
  does not name (endplate = prow, accent_line = blade, lip = prow, tcam #16181D, dark rim, rubber / compound grey).
  Every default that was used is listed in the palette's "defaults_used", so a review never hides a missing mapping.
- The view catalogue: FIA mm cameras (fixed or auto-framed into a safe rectangle), game-frame cameras (chase, POV,
  phone orbit) and the phone LOD rule (LOD1 below an effective 60 m, LOD2 beyond).
- Colour maths: sRGB <-> linear, CIE Lab / dE76, WCAG contrast, OKLab and the Machado 2009 CVD matrices (the same
  numbers as p26/validate_geom.py MACHADO; test_review.py checks they never drift).
"""
import copy
import math

PADOK_KEY = "padok"
REGISTRY_KEY_FOR = {"padok": "C"}  # design.json livery.palettes key -> registry PALETTES key
RIVAL_KEYS = ("slanchogled", "lazur", "lavandula", "pirin", "dunav")
ALL_KEYS = (PADOK_KEY,) + RIVAL_KEYS
PADOK_RED = "#E10600"
GHOST = "#F2C14E"  # the game's ghost hologram colour (spec 4.6: rivals keep dE >= 12 from it)
ASPHALT = "#3A3B3D"

SLOTS = ("carbon", "prow", "crown", "blade", "tcam", "endplate", "accent_line", "lip", "halo")  # halo: E40
TYRE_ZONES = ("rubber", "compound", "rim", "cover", "cover_ring", "hole", "nut", "inner")
# spec 4.6 rival slot rules + the W1 / W4 wheel decisions (dark rim, no light ring on Padok)
TYRE_DEFAULTS = {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#3A3D42", "hole": "#0C0D0E", "inner": "#141516"}
SHARED_DEFAULTS = {"trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C"}
LIGHT_INK_DEFAULT = "#EFEFEC"

MACHADO = {  # Machado, Oliveira & Fernandes 2009, severity 1.0, applied to LINEAR sRGB (as p26/validate_geom.py)
    "protan": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    "deutan": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    "tritan": ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}


# ==================================================================== colour maths
def hex_rgb8(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def lin_to_srgb(c):
    c = min(max(c, 0.0), 1.0)
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def hex_lin(h):
    return tuple(srgb_to_lin(v / 255.0) for v in hex_rgb8(h))


def lab_from_lin(lin):
    r, g, b = lin
    X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883

    def f(t):
        return t ** (1.0 / 3.0) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116

    return 116.0 * f(Y) - 16.0, 500.0 * (f(X) - f(Y)), 200.0 * (f(Y) - f(Z))


def lab_from_rgb8(rgb):
    return lab_from_lin(tuple(srgb_to_lin(v / 255.0) for v in rgb))


def de76_hex(a, b):
    return math.dist(lab_from_lin(hex_lin(a)), lab_from_lin(hex_lin(b)))


def rel_luminance(h):
    r, g, b = hex_lin(h)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = sorted((rel_luminance(a), rel_luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def cvd_lin(lin, kind):
    if kind == "normal":
        return tuple(lin)
    m = MACHADO[kind]
    return tuple(min(1.0, max(0.0, sum(m[i][j] * lin[j] for j in range(3)))) for i in range(3))


# ==================================================================== palettes
def _entry_colour(entry, *names):
    for n in names:
        v = entry.get(n)
        if isinstance(v, str) and v.startswith("#"):
            return v
    return None


def palette_from_design(key, entry, fallback):
    """A registry-shaped palette from a design.json livery.palettes entry (flat keys or nested slots / tyre)."""
    slots_in = dict(entry.get("slots") or {})
    tyre_in = dict(entry.get("tyre") or {})
    used = []

    def pick(name, *alts, default=None, why=""):
        v = slots_in.get(name) or _entry_colour(entry, name, *alts)
        if v is None:
            used.append(f"{name}={default} ({why})")
            return default
        return v

    prow = pick("prow", default=fallback["slots"]["prow"], why="fallback palette")
    blade = pick("blade", default=fallback["slots"]["blade"], why="fallback palette")
    slots = {
        "carbon": pick("carbon", default="#2B2E33", why="shared carbon"),
        "prow": prow,
        "crown": pick("crown", default=fallback["slots"]["crown"], why="fallback palette"),
        "blade": blade,
        "tcam": pick("tcam", default="#16181D", why="spec 4.6"),
        "endplate": pick("endplate", default=prow, why="spec 4.6 endplate = prow"),
        "accent_line": pick("accent_line", "accent", default=blade, why="spec 4.6 accent_line = blade"),
        "lip": pick("lip", default=prow, why="spec 4.6 lip = prow"),
        "halo": pick("halo", default=prow, why="E40 halo = the lower band's colour"),
    }
    tyre = {}
    for z in TYRE_ZONES:
        alts = {"nut": ("hub", "nut"), "cover": ("cover",), "cover_ring": ("cover_ring", "ring"), "rim": ("rim",),
                "compound": ("compound",), "rubber": ("rubber",)}.get(z, ())
        v = tyre_in.get(z) or _entry_colour(entry, *[f"tyre_{z}"], *alts)
        if v is None:
            if z == "cover_ring":
                v = tyre.get("cover") or _entry_colour(entry, "cover") or TYRE_DEFAULTS["rim"]
                used.append(f"tyre.cover_ring=cover ({v})")
            elif z == "nut":
                v = slots["crown"]
                used.append(f"tyre.nut=crown ({v})")
            elif z == "cover":
                v = slots["tcam"]
                used.append(f"tyre.cover=tcam ({v})")
            else:
                v = TYRE_DEFAULTS[z]
                used.append(f"tyre.{z}={v} (default)")
        tyre[z] = v
    pal = {"label": f"{entry.get('name', key)} (design.json livery.palettes.{key})", "slots": slots, "tyre": tyre}
    for k, v in SHARED_DEFAULTS.items():
        pal[k] = entry.get(k, v)
    pal["visor"] = entry.get("visor") or LIGHT_INK_DEFAULT
    pal["number_field"] = None
    pal["_defaults_used"] = used
    return pal


def resolve_palettes(design, registry_palettes, keys=ALL_KEYS):
    """{key: palette} for the review. Padok = registry C (frozen, W1); a rival = registry PALETTES[key] when present,
    else built from design.json livery.palettes[key]. Adds: key, name, number, marks (uMarksOn), inks {light, red,
    dark}, source, defaults_used, and a 'drift' list (design vs registry colour differences for the same slot)."""
    dpal = ((design or {}).get("livery") or {}).get("palettes") or {}
    out = {}
    for key in keys:
        entry = dict(dpal.get(key) or {})
        rkey = REGISTRY_KEY_FOR.get(key, key)
        if rkey in registry_palettes:
            pal = copy.deepcopy(registry_palettes[rkey])
            source = f"p26/registry.py PALETTES['{rkey}']"
            used = []
            for k, v in SHARED_DEFAULTS.items():
                if k not in pal:
                    pal[k] = v
                    used.append(f"{k}={v} (default)")
        elif entry:
            pal = palette_from_design(key, entry, registry_palettes["C"])
            source = f"design.json livery.palettes['{key}']"
            used = pal.pop("_defaults_used")
        else:
            raise KeyError(f"palette '{key}': neither registry PALETTES['{rkey}'] nor design livery.palettes['{key}']")
        drift = []
        for s in SLOTS:
            d = entry.get(s)
            if isinstance(d, str) and d.startswith("#") and d.upper() != pal["slots"][s].upper():
                drift.append(f"{s}: design {d} vs used {pal['slots'][s]}")
        for z, dk in (("cover", "cover"), ("cover_ring", "cover_ring"), ("nut", "hub"), ("rim", "rim")):
            d = entry.get(dk)
            if isinstance(d, str) and d.startswith("#") and d.upper() != pal["tyre"][z].upper():
                drift.append(f"tyre.{z}: design {dk} {d} vs used {pal['tyre'][z]}")
        marks = bool(pal.get("marks", entry.get("marks", key == PADOK_KEY)))
        light = pal.get("ink") if (pal.get("ink") or "").startswith("#") else None
        inks = {"light": entry.get("ink") or light or LIGHT_INK_DEFAULT,
                "red": entry.get("ink_red") or pal.get("ink_red") or PADOK_RED,
                "dark": entry.get("ink_dark") or pal.get("ink_dark") or pal["slots"]["prow"]}
        if not (entry.get("ink_dark") or pal.get("ink_dark")):
            used.append(f"ink.dark=prow {pal['slots']['prow']} (no ink_dark in the palette; the C atlas uses none)")
        pal.update({"key": key, "name": pal.get("name") or entry.get("name") or ("Падок" if key == PADOK_KEY else key),
                    "number": pal.get("number", entry.get("number")), "marks": marks, "inks": inks, "source": source,
                    "defaults_used": used, "drift": drift})
        out[key] = pal
    return out


def variant_ck(pal):
    """Ck: the Padok palette with its navy band slots (prow, lip) set to the tyre-cover black #16181D - the reference
    for the brand-ads navy-band thumbnail check (design acceptance.chase.navy_band_dE76_min_64px)."""
    ck = copy.deepcopy(pal)
    for s in ("prow", "lip"):
        ck["slots"][s] = "#16181D"
    ck["key"] = pal["key"] + "_Ck"
    ck["name"] = pal["name"] + " Ck"
    ck["source"] = pal["source"] + " + Ck (prow, lip -> #16181D)"
    return ck


# ==================================================================== rival lookalike check (W2 gate fix r3)
# Originality r3 (minor 'palette drift'): every re-spacing moved a rival out of one real identity into another
# (Renault / Jordan yellow-black, Petronas teal, McLaren papaya, Barclays light blue) because the palette searches knew
# exactly one exclusion point. This is the review-side exclusion table (it is never exported: the GLB names no third
# party). Values are APPROXIMATE public brand / broadcast colours from text sources (originality r3 sources; no images
# downloaded), good enough to keep a rival >= 20 dE76 away; P4 with reference images stays the authority.
LOOKALIKE_CROWNS = {  # a rival crown keeps >= LOOKALIKE_MIN_DE76 from each
    "McLaren papaya": "#FF8000", "papaya (2026 broadcast)": "#FF8700", "papaya (Pantone 151 C)": "#FF8200",
    "Mercedes / Petronas teal": "#00A19B", "Williams / Barclays light blue": "#00AEEF",
    "Williams / Barclays dark blue": "#00395D", "Williams broadcast blue": "#64C4FF", "Williams navy": "#041E42",
    "Alpine blue": "#0090FF", "Alpine pink": "#FF87BC", "Racing Bulls blue": "#6692FF", "Aston Martin green": "#00594F",
    "Aston Martin lime": "#CEDC00", "Audi titanium": "#A7A9AC", "Audi red": "#F50537", "Ferrari red": "#DC0000",
    "Red Bull navy": "#1B2A4E", "Red Bull red": "#CC1E4A",
    "Leyton House turquoise (historic)": "#00A3AD", "Mild Seven blue (historic)": "#0083CA",
    "Mild Seven light blue (historic)": "#5BC2E7",
}
LOOKALIKE_PAIRS = {  # a rival's (crown, flaps) or (crown, lower band) must not sit within 20 / 20 of a listed pair
    "Gulf blue / orange (historic)": ("#8DC8E8", "#F7941D"), "JPS black / gold (historic)": ("#111111", "#C9A246"),
    "Renault yellow / black (historic)": ("#FFD200", "#111111"), "Jordan yellow / black (historic)": ("#FFD700", "#111111"),
    "Haas white / black": ("#F4F4F4", "#111111"), "Haas white / red": ("#F4F4F4", "#E6002B"),
    "Cadillac grey-white / black": ("#E6E7E8", "#111111"), "Williams FW48 light blue / white": ("#00AEEF", "#F4F4F4"),
    "Racing Bulls white / blue": ("#F4F4F4", "#6692FF"), "Benetton green / blue (historic)": ("#00A651", "#0083CA"),
    "Marlboro red / white (historic)": ("#E10600", "#F4F4F4"),
}
LOOKALIKE_MIN_DE76 = 20.0


def lookalike_report(palettes, exceptions=None):
    """{rival: {nearest crown refs, pair hits, status}} + overall status. `exceptions` = {rival: why} from design
    acceptance.palette.lookalike_exceptions: a recorded, accepted risk (reported, not failed)."""
    exceptions = exceptions or {}
    out, ok_all = {}, True
    for key, pal in palettes.items():
        if key not in RIVAL_KEYS:
            continue
        s = pal["slots"]
        near = sorted((round(de76_hex(s["crown"], h), 1), n) for n, h in LOOKALIKE_CROWNS.items())
        crown_hits = [(d, n) for d, n in near if d < LOOKALIKE_MIN_DE76]
        pair_hits = []
        for n, (a, b) in LOOKALIKE_PAIRS.items():
            for second in ("blade", "prow"):
                da, db = de76_hex(s["crown"], a), de76_hex(s[second], b)
                if da < LOOKALIKE_MIN_DE76 and db < LOOKALIKE_MIN_DE76:
                    pair_hits.append({"pair": n, "with": second, "dE76": [round(da, 1), round(db, 1)]})
        hit = bool(crown_hits or pair_hits)
        exc = exceptions.get(key)
        status = "PASS" if not hit else ("ACCEPTED" if exc else "FAIL")
        ok_all &= status != "FAIL"
        out[key] = {"crown": s["crown"], "nearest": near[:3], "crown_hits": crown_hits, "pair_hits": pair_hits,
                    "status": status, **({"accepted_because": exc} if hit and exc else {})}
    return {"rule": f"PALETTE.LOOKALIKE (W2 gate fix r3, originality r3): each rival crown >= {LOOKALIKE_MIN_DE76:g} dE76 "
                    "from every LOOKALIKE_CROWNS entry, and no (crown, flaps) / (crown, lower band) within "
                    f"{LOOKALIKE_MIN_DE76:g} / {LOOKALIKE_MIN_DE76:g} of a LOOKALIKE_PAIRS entry; a hit recorded in "
                    "design acceptance.palette.lookalike_exceptions is reported as an accepted risk",
            "per_rival": out, "status": "PASS" if ok_all else "FAIL"}


def red_slots(pal, red=PADOK_RED, max_de=6.0):
    """Region slots painted in Padok red (spec 4.7 red places) for PALETTE.RED_SHARE."""
    return sorted(s for s in SLOTS if de76_hex(pal["slots"][s], red) <= max_de)


# ==================================================================== livery gates on flat masks (spec 4.7)
# PALETTE.RED_SHARE caps for livery C (hard from wave 2). The spec's 12 % per view was written for livery B, where red
# was an accent; in C red is the canvas, so the cap guards the two-colour identity instead (the navy band, the dark
# floor and the tyres must stay in every view) and the driver's view (glare). Values = the W2 measurements + a margin;
# design acceptance.palette.red_share_pct_max overrides them (W2 integration proposal until P4 / the chair ratify it).
RED_SHARE_CAPS_DEFAULT = {"side": 45.0, "top": 52.0, "front34": 42.0, "rear34": 42.0, "chase": 33.0, "pov": 15.0}

# LIVERY.TRICOLOUR: the automated proxy for "no view shows stacked horizontal bands of white, navy / blue and red"
# (P4 judges the images). A column of a flat (unlit) mask is flag-like when three vertically adjacent colour runs are
# red, white and blue in any order, each at least band_min_pct of the car's height in that view, and the thinnest at
# least ratio_min of the thickest (a flag's bands are equal; the 11 mm pinstripe against 130-205 mm fields is ~0.07).
# A view FAILs when flag-like columns run for span_min_pct of the car's width or more. Runs of other colours up to
# gap_px tall between two runs are anti-aliased edges and are skipped.
TRICOLOUR = {"ratio_min": 0.25, "band_min_pct": 4.0, "span_min_pct": 3.0, "gap_px": 2,
             "white": {"L_min": 80.0, "C_max": 12.0}, "red": {"C_min": 40.0, "h_deg": [345.0, 65.0]},
             "blue": {"C_min": 25.0, "h_deg": [250.0, 315.0]}}


def colour_class(L, a, b, t=TRICOLOUR):
    """'W' / 'R' / 'B' (white, red, blue-navy) or None for a CIE Lab colour."""
    C = math.hypot(a, b)
    h = math.degrees(math.atan2(b, a)) % 360.0
    if L >= t["white"]["L_min"] and C <= t["white"]["C_max"]:
        return "W"
    r0, r1 = t["red"]["h_deg"]
    if C >= t["red"]["C_min"] and (h >= r0 or h <= r1):
        return "R"
    b0, b1 = t["blue"]["h_deg"]
    if C >= t["blue"]["C_min"] and b0 <= h <= b1:
        return "B"
    return None


def _runs(col, gap_px):
    """[(class, length)] top -> bottom with short unclassified runs between two runs dropped and neighbours merged."""
    runs = []
    for c in col:
        if runs and runs[-1][0] == c:
            runs[-1][1] += 1
        else:
            runs.append([c, 1])
    out = []
    for i, (c, n) in enumerate(runs):
        if c is None and n <= gap_px and 0 < i < len(runs) - 1:
            continue
        if out and out[-1][0] == c:
            out[-1][1] += n
        else:
            out.append([c, n])
    return out


def tricolour_scan(columns, car_h_px, car_w_px, t=TRICOLOUR):
    """columns: per image column, the class sequence top -> bottom ('W' / 'R' / 'B' / None). Returns the metrics dict:
    flagged columns, the longest contiguous flagged span (px and % of the car width), the largest band ratio seen with
    every band above the size floor, the largest ratio of ANY red / white / blue stack (the pinstripe's), status."""
    band_min = max(1.0, t["band_min_pct"] / 100.0 * car_h_px)
    flagged, best_gated, best_any, run, longest = 0, 0.0, 0.0, 0, 0
    for col in columns:
        rs = _runs(col, t["gap_px"])
        hit = False
        for i in range(len(rs) - 2):
            trio = rs[i:i + 3]
            if {c for c, _ in trio} != {"R", "W", "B"}:
                continue
            hs = [n for _, n in trio]
            ratio = min(hs) / max(hs)
            best_any = max(best_any, ratio)
            if min(hs) >= band_min:
                best_gated = max(best_gated, ratio)
                if ratio >= t["ratio_min"]:
                    hit = True
        flagged += hit
        run = run + 1 if hit else 0
        longest = max(longest, run)
    span_pct = 100.0 * longest / max(car_w_px, 1)
    return {"flagged_columns": flagged, "longest_span_px": longest, "longest_span_pct": round(span_pct, 2),
            "max_ratio_gated": round(best_gated, 3), "max_ratio_any_stack": round(best_any, 3),
            "band_min_px": round(band_min, 1), "status": "FAIL" if span_pct >= t["span_min_pct"] else "PASS"}


def red_share_gate(per_view, caps):
    """{view: {value, max, status}} for the capped views present in per_view ({view: {red_share_pct}})."""
    out = {}
    for v, cap in caps.items():
        if v in per_view:
            val = per_view[v]["red_share_pct"]
            out[v] = {"value": val, "max": cap, "status": "PASS" if val <= cap else "FAIL"}
    return out


# ==================================================================== views
VF_LOD_REF = 57.1  # vertical FOV of the LOD reference (spec 6.2) = the chase camera's 88 deg horizontal at 16:9
PHONE_W, PHONE_H = 844, 390
CHASE = {"eye": (0.0, 3.35, -8.8), "target": (0.0, 0.9, 12.0), "hfov": 88.0}
POV_R1 = {"pitch_deg": 7.0, "lift_mm": 40.0, "forward_mm": -20.0, "side_mm": -30.0, "hfov": 75.0,
          "note": "design/common.py framing_r1 (pitch 7, lift 40, forward -20, side -30 game mm), onboardFovH 75 "
                  "(broadcast default); the eye is extras eye.design + (side, lift, forward) as camera.js "
                  "placeOnboardEye; Blender POV = the car only (no wheel, hands or cockpit shell) - the POV harness "
                  "is the authority for framing"}

# Fixed FIA-mm cameras (eye, target, hfov | ortho scale m, w, h) - identical to build/w1-fyi render_fyi.py, so the
# wave-2 renders compare 1:1 with the wave-1 sheets
FIXED = {
    "hero34": ("PERSP", (-5900, -6300, 2050), (1440, 0, 330), 36.0, 1920, 1080),
    "rear34w": ("PERSP", (9900, -5000, 2900), (1850, 0, 400), 36.0, 1920, 1080),
    "front34": ("PERSP", (-2800, -3900, 1600), (1500, 0, 400), 38.0, 1600, 900),
    "rear34": ("PERSP", (6300, -3900, 1900), (2200, 0, 420), 38.0, 1600, 900),
    "side": ("ORTHO", (1500, -9000, 480), (1500, 0, 480), 5.8, 1800, 620),
    "top": ("ORTHO", (1500, 0, 9000), (1500, 0, 0), 5.8, 1800, 860),
    "front": ("ORTHO", (-9000, 0, 500), (1500, 0, 500), 2.4, 1600, 800),  # head-on (W2 LIVERY.TRICOLOUR masks)
    "rear": ("ORTHO", (12000, 0, 500), (1500, 0, 500), 2.4, 1600, 800),
    "feed11w": ("PERSP", (-4300, -5200, 1700), (1300, 0, 330), 44.0, 1080, 1080),  # the w1 navy-band check camera
    "thumb": ("PERSP", (-3300, -5600, 1900), (1450, 0, 330), 44.0, 710, 370),
    "rw_close": ("PERSP", (6300, -2900, 1750), (3850, 0, 760), 40.0, 1600, 900),
    "fw_close": ("PERSP", (-3100, -2400, 1150), (-750, -150, 260), 36.0, 1600, 900),
    # marks QA: both sides (the right-hand panels carry U-flipped UVs), the nose tip head-on, the RW endplates
    "side_right": ("ORTHO", (1500, 9000, 480), (1500, 0, 480), 5.8, 1800, 620),
    "right34": ("PERSP", (-2800, 3900, 1600), (1500, 0, 400), 38.0, 1600, 900),
    "nose_front": ("PERSP", (-3400, 0, 420), (-1265, 0, 163), 16.0, 1280, 720),
    "flank_left": ("PERSP", (1600, -3600, 700), (1600, 0, 420), 30.0, 1600, 900),
    "flank_right": ("PERSP", (1600, 3600, 700), (1600, 0, 420), 30.0, 1600, 900),
    "rw_close_right": ("PERSP", (6300, 2900, 1750), (3850, 0, 760), 40.0, 1600, 900),
}

# Auto-framed ad plates: the camera looks from direction `dir` (FIA, from the car towards the camera) at `target`
# with `hfov` (or ORTHO); the distance and the target offset are solved so the whole LOD0 car (wheels, wings, helmet)
# fills the safe rectangle (fractions of the image, top-left origin) and is centred in it. Safe rectangles keep the
# platforms' UI clear: feed tiles leave the top ~16 % for a headline, 9:16 stories keep the top 15 % (profile bar)
# and the bottom 21 % (reply bar / CTA) free (Instagram / Facebook story safe zones, 250 / 340 px of 1920 + margin)
AD = {
    "ad_feed11": {"kind": "PERSP", "dir": (-1.00, -0.86, 0.27), "target": (1440, 0, 360), "hfov": 34.0,
                  "size": (1080, 1080), "safe": (0.06, 0.18, 0.94, 0.86)},
    "ad_feed45": {"kind": "PERSP", "dir": (-1.00, -0.95, 0.40), "target": (1440, 0, 360), "hfov": 32.0,
                  "size": (1080, 1350), "safe": (0.06, 0.20, 0.94, 0.86)},
    # W2 gate fix r2 (brand-ads r2, major): the high front-3/4 (-1, -0.48, 0.95) looked along the car, so the fore-aft
    # engine-cover lockup on its 50 deg panel was a sheared sliver and the nose 26 the dominant mark; a side-biased high
    # 3/4 of the feed45 family reads the lockup square-on
    "ad_story_hero": {"kind": "PERSP", "dir": (-1.00, -0.95, 0.60), "target": (1440, 0, 300), "hfov": 30.0,
                      "size": (1080, 1920), "safe": (0.07, 0.15, 0.93, 0.79)},
    # W2 gate fix r3 (brand-ads r3, major 'head-on story', option b): the head-on plate carried no readable brand -
    # the nose maker name is a 30 mm tab on a 62 mm face, and from the front the cover lockups are edge-on (a raised
    # what-if showed only „Па“) - so the second story is a HIGH FRONT-3/4 (~45 deg up), more head-on than
    # ad_story_hero and high enough to see the cover lockup over the airbox (a 32 deg one showed only „Пад…“); the car
    # runs down the 9:16 frame, letter-level contrast gated like every plate
    "ad_story_front": {"kind": "PERSP", "dir": (-1.00, -0.55, 1.10), "target": (1440, 0, 380), "hfov": 26.0,
                       "size": (1080, 1920), "safe": (0.07, 0.15, 0.93, 0.79)},
    # W2 gate fix r1 (brand-ads r1): the top-down story is framed nose-DOWN ("up": "tail"; the nose number reads from
    # the front, A2.6.2 - nose-up showed it upside down)
    # W2 gate fix r2 (brand-ads r2, minor): no car mark reads upright here (the two lockups run fore-aft on the engine
    # cover's side panels); this plate carries the brand in its layout headline (the top 15 % safe band), by design
    "ad_story_top": {"kind": "ORTHO", "dir": (0.0, 0.0, 1.0), "target": (1440, 0, 0), "up": "tail",
                     "size": (1080, 1920), "safe": (0.07, 0.15, 0.93, 0.79),
                     "brand_in": "layout headline (vertical car marks accepted in a 9:16 story)"},
    # W2 gate fix r2 (brand-ads r2, minor): the rear-3/4 follow plate, so the dark studio's mirror images on the RW
    # endplates' inner faces (the white patch the r2 panel found) are gated with the other plates
    "ad_follow45": {"kind": "PERSP", "dir": (1.00, -0.55, 0.30), "target": (1700, 0, 400), "hfov": 30.0,
                    "size": (1080, 1350), "safe": (0.06, 0.20, 0.94, 0.86)},
    # W2 gate fix r3 (brand-ads r3, major 'lockup contrast'): the car's RIGHT side is gated too - the mirrored feed and
    # story heroes (the studio lit only the left side before: the right lockup fell to 2.36:1) - and the straight-behind
    # chase plate (the in-game camera family; acceptance for the rear-quarter major: the URL whole, no word twice)
    "ad_feed11_right": {"kind": "PERSP", "dir": (-1.00, 0.86, 0.27), "target": (1440, 0, 360), "hfov": 34.0,
                        "size": (1080, 1080), "safe": (0.06, 0.18, 0.94, 0.86)},
    "ad_story_hero_right": {"kind": "PERSP", "dir": (-1.00, 0.95, 0.60), "target": (1440, 0, 300), "hfov": 30.0,
                            "size": (1080, 1920), "safe": (0.07, 0.15, 0.93, 0.79)},
    "ad_chase45": {"kind": "PERSP", "dir": (1.00, -0.15, 0.30), "target": (2000, 0, 400), "hfov": 30.0,
                   "size": (1080, 1350), "safe": (0.06, 0.20, 0.94, 0.86)},
}

# W2 gate fix r3 (brand-ads r3, major 'lockup contrast'): the letter-level check's minimum (WCAG, spec 4.5 large text)
LOCKUP_CONTRAST_MIN = 3.0

PHONE_DISTANCES = (15, 30, 60, 80)
PHONE_ORBITS = {"w1cam": (28.0, 1.7), "follow": (0.0, 0.72)}  # azimuth deg (0 = behind), camera height m


def hfov_for(vfov_deg, w, h):
    return math.degrees(2 * math.atan(math.tan(math.radians(vfov_deg) / 2) * w / h))


def vfov_for(hfov_deg, w, h):
    return math.degrees(2 * math.atan(math.tan(math.radians(hfov_deg) / 2) * h / w))


def d_eff(d, vfov=VF_LOD_REF):
    """The projected LOD metric (spec 6.2): distance scaled to the LOD reference's vertical FOV."""
    return d * math.tan(math.radians(vfov) / 2) / math.tan(math.radians(VF_LOD_REF) / 2)


def phone_lod(d, vfov=VF_LOD_REF):
    """Phones (spec 3.5): LOD1 below an effective 60 m, LOD2 beyond (the player's chase car is LOD1)."""
    return 1 if d_eff(d, vfov) < 60.0 else 2


def orbit(d, az_deg, h, target_h=0.45):
    """Game-frame orbit camera: az 0 = straight behind (the nose is +Z), 90 = the car's left side, 180 = head-on."""
    a = math.radians(az_deg)
    return (d * math.sin(a), h, -d * math.cos(a)), (0.0, target_h, 0.0)


def pov_eye(eye_design, prof=POV_R1):
    """Game-frame eye + look target for the onboard camera (camera.js placeOnboardEye: design eye + ONBOARD_EYE, the
    chassis frame looking along +Z, pitched down by onboardPitch)."""
    ex, ey, ez = eye_design
    eye = (ex + prof["side_mm"] / 1000.0, ey + prof["lift_mm"] / 1000.0, ez + prof["forward_mm"] / 1000.0)
    p = math.radians(prof["pitch_deg"])
    return eye, (eye[0], eye[1] - math.sin(p) * 10.0, eye[2] + math.cos(p) * 10.0)


def safe_to_ndc(safe):
    """(x0, y0, x1, y1) image fractions, top-left origin -> NDC (x0, x1, y0, y1), y up."""
    x0, y0, x1, y1 = safe
    return 2 * x0 - 1, 2 * x1 - 1, 1 - 2 * y1, 1 - 2 * y0
