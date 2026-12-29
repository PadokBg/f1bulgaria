# SPDX-License-Identifier: GPL-3.0-or-later
"""P26 review sheets + metrics from a review_eevee.py output folder (system Python 3.11 + Pillow; no numpy, no bpy).

  python -B REPO/scripts/game/car/tools/review/review_sheets.py <review out dir> [--label "w2 r1 ..."]

Reads every index_*.json in the folder and writes <dir>/sheets/*.png and <dir>/review_summary.json:
  sheet_views.png         Padok: hero34, rear34w, front34, rear34, side, top, chase, pov
  sheet_marks.png         the marks QA views (both flanks, nose tip, RW endplates)
  sheet_ads_<bd>.png      the ad plates per backdrop, with the safe rectangle drawn (the plates themselves are clean)
  sheet_aero.png          Corner | Straight | changed pixels (dE76 > 10 in red) per view
  sheet_rivals.png        all six cars: 3/4 (hero34), chase, POV
  sheet_phone_<aa>.png    the 844x390 distance strip, crops at nearest zoom x2..x10 + the chase player 1:1
  sheet_thumbs.png        71x37 x4 and 24x12 x8 (nearest) at LOD0 / LOD1 / LOD2, per palette
  sheet_cvd.png           the 710x370 LOD1 thumbnails (half size) under normal / deutan / protan / tritan vision
                          (Machado 2009, severity 1, linear RGB), with the ghost colour chip
Metrics added in review_summary.json (beside the ones review_eevee.py measured):
  navy_band   feed11w (the w1 camera) and ad_feed11, C vs Ck, downsampled (Lanczos) to 1080 / 110 / 64 / 48 px:
              median / p10 dE76 over the pixels that differ, share under dE 5 (build/w1/tools/navy_de.py, gate at 64 px
              median >= 10 on feed11w)
"""
import argparse
import json
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

import review_lib as RL  # noqa: E402

BG = (18, 19, 22)
FG = (232, 233, 236)
DIM = (150, 153, 160)
FONT_DIRS = (Path(r"C:\Windows\Fonts"), Path("/usr/share/fonts/truetype/dejavu"))


def font(size, bold=False):
    names = (("segoeuib.ttf", "DejaVuSans-Bold.ttf") if bold else ("segoeui.ttf", "DejaVuSans.ttf"))
    for d in FONT_DIRS:
        for n in names:
            if (d / n).exists():
                return ImageFont.truetype(str(d / n), size)
    return ImageFont.load_default()


def load(p):
    return Image.open(p).convert("RGB")


def fit_w(im, w, nearest=False):
    h = round(im.height * w / im.width)
    return im.resize((w, h), Image.NEAREST if nearest else Image.LANCZOS)


def zoom(im, k):
    return im.resize((im.width * k, im.height * k), Image.NEAREST)


def sheet(title, sub, rows, out, gap=12, pad=20):
    """rows: [[(image, caption), ...], ...] - images already sized. Captions under each tile."""
    f_t, f_s, f_c = font(30, True), font(17), font(16)
    cap_h = 26
    widths = [sum(im.width for im, _ in r) + gap * (len(r) - 1) for r in rows]
    text_w = max(f_t.getlength(title), f_s.getlength(sub or ""))
    W = max(widths + [900, round(text_w)]) + 2 * pad
    H = pad + 44 + (26 if sub else 0) + sum(max(im.height for im, _ in r) + cap_h + gap for r in rows) + pad
    s = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(s)
    d.text((pad, pad), title, font=f_t, fill=FG)
    y = pad + 44
    if sub:
        d.text((pad, y), sub, font=f_s, fill=DIM)
        y += 26
    for r in rows:
        x = pad
        rh = max(im.height for im, _ in r)
        for im, cap in r:
            s.paste(im, (x, y))
            if cap:
                d.text((x, y + im.height + 3), cap, font=f_c, fill=DIM)
            x += im.width + gap
        y += rh + cap_h + gap
    out.parent.mkdir(parents=True, exist_ok=True)
    s.save(out, optimize=True)
    return str(out)


def chase_crop(im, w=560):
    """The chase camera keeps the car small (11-12 % of the width, spec 5.5): a crop around it, scaled up."""
    W, H = im.size
    return fit_w(im.crop((round(0.40 * W), round(0.63 * H), round(0.60 * W), round(0.96 * H))), w)


def lab_px(rgb):
    return RL.lab_from_rgb8(rgb)


# ------------------------------------------------------------------ metrics
def navy_band(pc, pk, widths):
    A, B = load(pc), load(pk)
    row = {}
    for w in widths:
        h = round(A.height * w / A.width)
        a = A if w == A.width else A.resize((w, h), Image.LANCZOS)
        b = B if w == B.width else B.resize((w, h), Image.LANCZOS)
        des = []
        for ca, cb in zip(a.getdata(), b.getdata()):
            if sum(abs(i - j) for i, j in zip(ca, cb)) < 6:
                continue
            des.append(math.dist(lab_px(ca), lab_px(cb)))
        des.sort()
        n = len(des)
        row[str(w)] = {"band_px": n, "median_dE76": round(des[n // 2], 2) if n else None,
                       "p10_dE76": round(des[n // 10], 2) if n else None,
                       "share_dE_lt5": round(sum(x < 5 for x in des) / n, 3) if n else None}
    return row


def diff_mask(pa, pb):
    """A copy of pa with every pixel whose dE76 against pb exceeds 10 painted pure red (dimmed elsewhere)."""
    a, b = load(pa), load(pb)
    out = []
    for ca, cb in zip(a.getdata(), b.getdata()):
        if ca == cb:
            out.append(tuple(v // 3 for v in ca))
            continue
        out.append((255, 0, 0) if math.dist(lab_px(ca), lab_px(cb)) > 10 else tuple(v // 3 for v in ca))
    im = Image.new("RGB", a.size)
    im.putdata(out)
    return im


_LUT = [RL.srgb_to_lin(i / 255.0) for i in range(256)]


def cvd_image(im, kind):
    if kind == "normal":
        return im.copy()
    m = RL.MACHADO[kind]
    out = []
    cache = {}
    for px in im.getdata():
        v = cache.get(px)
        if v is None:
            lin = [_LUT[c] for c in px]
            sim = [min(1.0, max(0.0, sum(m[i][j] * lin[j] for j in range(3)))) for i in range(3)]
            v = tuple(round(255 * RL.lin_to_srgb(c)) for c in sim)
            cache[px] = v
        out.append(v)
    o = Image.new("RGB", im.size)
    o.putdata(out)
    return o


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--label", default="")
    a = ap.parse_args()
    D = Path(a.dir).resolve()
    idx = {}
    renders = {}
    metrics = {}
    for p in sorted(D.glob("index_*.json")):
        j = json.loads(p.read_text(encoding="utf-8"))
        for k in ("build", "glb_sha256", "design_sha256", "atlas", "blender", "samples", "palettes", "aero_pose",
                  "ao_range", "p26_version", "git", "report_generated_at_utc"):
            idx.setdefault(k, j.get(k))
        for r in j["renders"]:
            renders[r["file"]] = r
        for k, v in j.get("metrics", {}).items():
            metrics[k] = v
        idx.setdefault("cameras", {}).update(j.get("cameras", {}))
    if not renders:
        raise SystemExit(f"no index_*.json with renders in {D}")
    S = D / "sheets"
    atlas = idx.get("atlas") or {}
    atlas_note = ("marks: " + (Path(atlas["path"]).name + f" (sha {atlas['sha256'][:8]}, {atlas['found_by']})"
                               if atlas.get("path") else "none (no atlas)"))
    head = (f"{a.label + ' · ' if a.label else ''}GLB {str(idx.get('glb_sha256'))[:8]} · {atlas_note} · "
            f"EEVEE {idx.get('samples')} spp · Khronos PBR Neutral · Blender {idx.get('blender')}")
    have = lambda rel: (D / rel).exists()  # noqa: E731
    out = {"sheets": {}, "head": head}

    # views
    rows = []
    if have("views/hero34_padok.png"):
        rows.append([(fit_w(load(D / "views/hero34_padok.png"), 1200), "hero34"),
                     (fit_w(load(D / "views/rear34w_padok.png"), 1200), "rear34w")])
        rows.append([(fit_w(load(D / f"views/{v}_padok.png"), 600), v) for v in ("front34", "rear34", "chase", "pov")])
        rows.append([(fit_w(load(D / "views/side_padok.png"), 1200), "side (ortho)"),
                     (fit_w(load(D / "views/top_padok.png"), 1200), "top (ortho, nose left)")])
        out["sheets"]["views"] = sheet("Падок P26 · views", head, rows, S / "sheet_views.png")
    # marks QA
    mk = sorted(D.glob("marks/*_padok.png"))
    if mk:
        tiles = [(fit_w(load(p), 800), p.stem.replace("_padok", "")) for p in mk]
        rows = [tiles[i:i + 3] for i in range(0, len(tiles), 3)]
        out["sheets"]["marks"] = sheet("Падок P26 · marks QA (both sides, nose, endplates)", head, rows,
                                       S / "sheet_marks.png")
    # ads
    for bd in ("light", "dark"):
        names = [n for n in RL.AD if have(f"ads/{n}_padok_{bd}.png")]
        if not names:
            continue
        tiles = []
        for n in names:
            im = load(D / f"ads/{n}_padok_{bd}.png")
            x0, y0, x1, y1 = RL.AD[n]["safe"]
            dr = ImageDraw.Draw(im)
            dr.rectangle([x0 * im.width, y0 * im.height, x1 * im.width, y1 * im.height], outline=(255, 214, 0), width=3)
            tiles.append((fit_w(im, 540 if im.width == im.height or im.height < 1500 else 420),
                          f"{n} {im.width}x{im.height}"))
        rows_t = [tiles[i:i + 4] for i in range(0, len(tiles), 4)]
        out["sheets"][f"ads_{bd}"] = sheet(f"Падок P26 · ad plates ({bd} cyclorama; yellow = platform-safe area)",
                                           head, rows_t, S / f"sheet_ads_{bd}.png")
    # aero
    rows = []
    for v in ("chase", "rear34w", "rw_close", "fw_close"):
        pc, ps = D / f"aero/{v}_padok_corner.png", D / f"aero/{v}_padok_straight.png"
        if pc.exists() and ps.exists():
            dm = diff_mask(pc, ps)
            rows.append([(fit_w(load(pc), 560), f"{v} Corner"), (fit_w(load(ps), 560), f"{v} Straight"),
                         (fit_w(dm, 560), "dE76 > 10 (red)")])
    pc, ps = D / "aero/phone_chase_lod1_padok_corner_msaa.png", D / "aero/phone_chase_lod1_padok_straight_msaa.png"
    if pc.exists():
        g = (metrics.get("aero") or {}).get("gate", {})
        rows.append([(load(pc), "phone chase LOD1 Corner (844x390, 1:1)"), (load(ps), "Straight"),
                     (diff_mask(pc, ps), f"changed {g.get('value_px')} px (gate >= 250: {g.get('status')})")])
    if rows:
        out["sheets"]["aero"] = sheet("Падок P26 · Corner vs Straight Mode (extras pivots)", head, rows,
                                      S / "sheet_aero.png")
    # rivals (+ Padok)
    rows = []
    for key in RL.ALL_KEYS:
        base = "views" if key == RL.PADOK_KEY else "rivals"
        ps = [D / f"{base}/{v}_{key}.png" for v in ("hero34", "chase", "pov")]
        if all(p.exists() for p in ps):
            pal = (idx.get("palettes") or {}).get(key, {})
            nm = f"{pal.get('name', key)} #{pal.get('number')}"
            rows.append([(fit_w(load(ps[0]), 560), f"{nm} · 3/4"), (fit_w(load(ps[1]), 560), "chase"),
                         (chase_crop(load(ps[1]), 280), "chase (crop)"), (fit_w(load(ps[2]), 560), "POV (R1 eye)")])
    if rows:
        out["sheets"]["rivals"] = sheet("P26 · Падок + five rivals (uMarksOn 0 on rivals)", head, rows,
                                        S / "sheet_rivals.png")
    # phone strips
    for aa in ("msaa", "noaa", "ref"):
        rows = []
        for key in RL.ALL_KEYS:
            row = []
            for lab in RL.PHONE_ORBITS:
                for dd in RL.PHONE_DISTANCES:
                    lod = RL.phone_lod(dd)
                    p = D / f"phone/{lab}_{dd}m_lod{lod}_{key}_{aa}.png"
                    if not p.exists():
                        continue
                    im = load(p)
                    # the crop shrinks with distance and the nearest zoom grows, so every tile is ~360 x 200 and
                    # shows the phone's real pixels (15 m: 180 x 100 x2 ... 80 m: 34 x 19 x10)
                    k = max(2, round(2 * dd / 15))
                    cw, ch = round(180 / k), round(100 / k)
                    cx, cy = im.width // 2, im.height // 2
                    row.append((zoom(im.crop((cx - cw // 2, cy - ch // 2, cx - cw // 2 + cw, cy - ch // 2 + ch)), k),
                                f"{lab} {dd} m LOD{lod} x{k}"))
            p = D / f"phone/chase_player_lod1_{key}_{aa}.png"
            if p.exists():
                row.append((load(p), f"{key} chase player LOD1 (844x390, 1:1)"))
            if row:
                rows.append(row)
        if rows:
            # W2 gate fix r1 (phone-rivals r1): 'msaa' supersamples shading (4 EEVEE samples), so it also smooths the SDF
            # ink and the AO - real phone MSAA only anti-aliases geometry edges; judge the marks on the noaa sheet
            note = {"msaa": "msaa = GEOMETRY-edge AA only on a phone (this 4-sample render also smooths shader ink: judge "
                            "marks on noaa)", "noaa": "noaa = the phone shader's own ink edges", "ref": "64-sample reference"}
            out["sheets"][f"phone_{aa}"] = sheet(
                f"P26 · phone strip 844x390, {aa} ({note[aa]}; crops, nearest zoom; right: the chase player 1:1)",
                head, rows,
                S / f"sheet_phone_{aa}.png")
    # thumbs
    rows = []
    for key in RL.ALL_KEYS:
        row = []
        for lod in (0, 1, 2):
            p = D / f"thumbs/thumb_71x37_lod{lod}_{key}.png"
            if p.exists():
                row.append((zoom(load(p), 4), f"{key} 71x37 LOD{lod}"))
        for lod in (0, 1, 2):
            p = D / f"thumbs/thumb_24x12_lod{lod}_{key}.png"
            if p.exists():
                row.append((zoom(load(p), 8), f"24x12 LOD{lod}"))
        if row:
            rows.append(row)
    if rows:
        out["sheets"]["thumbs"] = sheet("P26 · thumbnails (x4 / x8 nearest)", head, rows, S / "sheet_thumbs.png")
    # CVD
    rows = []
    for key in RL.ALL_KEYS:
        p = D / f"thumbs/thumb_710x370_lod1_{key}.png"
        if not p.exists():
            continue
        im = load(p).resize((284, 148), Image.LANCZOS)
        row = [(cvd_image(im, k), f"{key} · {k}") for k in ("normal", "deutan", "protan", "tritan")]
        rows.append(row)
    if rows:
        chip = Image.new("RGB", (284, 148), RL.hex_rgb8(RL.GHOST))
        rows.append([(cvd_image(chip, k), f"ghost {RL.GHOST} · {k}") for k in ("normal", "deutan", "protan", "tritan")])
        out["sheets"]["cvd"] = sheet("P26 · colour-vision simulation (Machado 2009, severity 1)", head, rows,
                                     S / "sheet_cvd.png")
    # navy band
    nb = {}
    for v, widths in (("feed11w", (1080, 110, 64, 48)), ("ad_feed11", (1080, 110, 64, 48))):
        pc, pk = D / f"navy/{v}_padok.png", D / f"navy/{v}_padok_Ck.png"
        if pc.exists() and pk.exists():
            nb[v] = navy_band(pc, pk, widths)
    if nb:
        g = nb.get("feed11w", {}).get("64", {}).get("median_dE76")
        acc = {}
        try:
            design = json.loads((Path(idx.get("build") or "") / "design.json").read_text(encoding="utf-8"))
            acc = (design.get("acceptance") or {}).get("chase") or {}
        except (OSError, ValueError):
            acc = {}
        r2 = acc.get("navy_band_rule_w2") or {}
        if r2:
            # W2 gate fix r1 (brand-ads r1 + phone-rivals r1): the r3 '>= 10 at 64 px' was calibrated on the w1 renderer
            # (the w1 build reads 9.81 there, 9.26 on this toolkit); the w2 rule: the 64 px median on BOTH plates, the 110
            # px median, and the share of band pixels under dE 5 at 64 px (the band must not go black in patches)
            vals = {v: (nb.get(v, {}).get("64", {}) or {}) for v in r2["views"]}
            v110 = {v: (nb.get(v, {}).get("110", {}) or {}).get("median_dE76") for v in r2["views"]}
            ok64 = all((vals[v].get("median_dE76") or 0.0) >= float(r2["min_64px_median"]) for v in vals)
            ok110 = all((v110[v] or 0.0) >= float(r2["min_110px_median"]) for v in v110)
            okshare = all((vals[v].get("share_dE_lt5") if vals[v].get("share_dE_lt5") is not None else 1.0)
                          <= float(r2["max_share_dE_lt5_64px"]) for v in vals)
            nb["gate"] = {"rule": r2["rule"], "value": {v: vals[v].get("median_dE76") for v in vals},
                          "value_110": v110, "share_dE_lt5_64": {v: vals[v].get("share_dE_lt5") for v in vals},
                          "min": float(r2["min_64px_median"]), "min_110": float(r2["min_110px_median"]),
                          "max_share": float(r2["max_share_dE_lt5_64px"]),
                          "status": "PASS" if ok64 and ok110 and okshare else "FAIL", "marks": atlas_note,
                          "status_note": r2.get("status", ""),
                          "r3_threshold_reported": {"rule": "feed11w at 64 px >= 10 (w1 renderer calibration)",
                                                    "value": g, "status": "PASS" if g is not None and g >= 10 else "FAIL"}}
        else:
            nb["gate"] = {"rule": "feed11w at 64 px: median dE76 (C vs Ck) over the band >= 10 (design acceptance.chase."
                                  "navy_band_dE76_min_64px; w1: 9.81 without marks)", "value": g, "min": 10.0,
                          "status": "PASS" if g is not None and g >= 10 else "FAIL",
                          "marks": atlas_note}
        metrics["navy_band"] = nb
    # rendered-crown CVD pack (W2 gate fix r1)
    rows = []
    for lname in ("chase_near", "orbit_pack"):
        p = D / f"pack/{lname}_msaa.png"
        if p.exists():
            im = load(p)
            rows.append([(cvd_image(im, k), f"{lname} · {k}") for k in ("normal", "deutan", "protan", "tritan")])
    if rows:
        out["sheets"]["pack"] = sheet("P26 · six-car phone pack (chase / orbit layouts, pictures only) under CVD", head,
                                      rows, S / "sheet_pack_cvd.png")
    # the equal-distance lineup (the W8 gate), order 0, downsampled to the phone frame: W2 gate fix r3 shows the gated
    # rows (12 / 20 m) in the four gated worlds
    rows = []
    for wname in ("day", "neutral", "golden_a", "night"):
        for z in (12, 20):
            p = D / f"pack/lineup_{wname}_{z}m_o0_msaa.png"
            if p.exists():
                im = load(p).resize((RL.PHONE_W, RL.PHONE_H), Image.LANCZOS)
                rows.append([(cvd_image(im, k), f"{wname} {z} m · {k}") for k in ("normal", "deutan", "protan", "tritan")])
    if rows:
        g = (metrics.get("pack") or {}).get("gate") or {}
        def fmt(r):
            if not r:
                return "-"
            if isinstance(r, dict):  # W2 gate fix r3 rows
                return f"{r.get('value')} ({r.get('row')} {r.get('vision')} {r.get('pair')} by {r.get('by')})"
            return f"{r[1]} ({r[3]} {r[4]} {r[5]}/{r[6]})"
        out["sheets"]["lineup"] = sheet(f"P26 · W8 lineup (abreast, order 0; on screen L->R Слънчоглед Лазур Дунав Лавандула Падок Пирин) · "
                                        f"min pair {fmt(g.get('min_car_pair'))} · by vision {g.get('min_car_pair_by_vision')} · "
                                        f"asphalt {fmt(g.get('min_asphalt'))}: {g.get('status')} (floor {g.get('need_cvd')}, "
                                        f"target {(g.get('target') or {}).get('min')}: {(g.get('target') or {}).get('status')})",
                                        head, rows, S / "sheet_lineup_cvd.png")
    summary = {"dir": str(D), "head": head, "provenance": {k: idx.get(k) for k in (
        "build", "glb_sha256", "design_sha256", "atlas", "blender", "samples", "p26_version", "git",
        "report_generated_at_utc")}, "sheets": out["sheets"], "metrics": metrics,
        "palettes": idx.get("palettes"), "aero_pose": idx.get("aero_pose"), "ao_range": idx.get("ao_range"),
        "renders": len(renders)}
    (D / "review_summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False), encoding="utf-8")
    rs = (metrics.get("red_share") or {}).get("gate") or {}
    tc = metrics.get("tricolour") or {}
    print(json.dumps({"sheets": out["sheets"], "navy_gate": metrics.get("navy_band", {}).get("gate"),
                      "pack_gate": (metrics.get("pack") or {}).get("gate"),
                      "aero_gate": (metrics.get("aero") or {}).get("gate"),
                      "red_share_gate": {"status": rs.get("status"), "per_view": rs.get("per_view")},
                      "tricolour_gate": {"status": tc.get("status"), "max_ratio_any_stack": tc.get("max_ratio_any_stack")}},
                     indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
