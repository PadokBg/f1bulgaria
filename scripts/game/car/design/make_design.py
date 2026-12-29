"""Writes p26_design.json, the parametric source of truth for the Padok P26 generator (spec v1.1), from the section
modules of this folder.

    python -B scripts/game/car/design/make_design.py --out <build dir>/design.json [--variant <name>] [--eol lf|crlf]

Section owners (one module per build group, so groups can work in parallel without touching each other's numbers):
    common.py           _meta, planes, pose, scale, envelope, design_language, cameras, numbers, livery, lod, budgets,
                        acceptance (shared: a change here is a cross-group change)
    g1_driver_zone.py   nose_chassis, cockpit, halo, mirrors                    (+ VARIANTS: the W0-D halo package)
    g2_rear_body.py     sidepods, engine_cover, fin, tail, exhaust
    g3_floor.py         floor, diffuser
    g4_wings.py         front_wing, rear_wing
    g5_running_gear.py  wheels, suspension, wheel_bodywork

KEY_ORDER is the JSON's top-level key order (the W0 order); a new section is appended to it and to its owner module.
The output is a pure function of these files: json.dumps(indent=1, ensure_ascii=False), UTF-8, no trailing newline.
--eol picks the line ending explicitly, so the bytes (and the sha256 that report.json records) do not depend on the
platform: lf is the repository convention (.gitattributes eol=lf); crlf reproduces the wave-0 files, which were written
in Windows text mode. The output never goes into the repository: every build folder generates its own copy.
"""
import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # the repo's .gitignore has no __pycache__ rule

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import common  # noqa: E402
import g1_driver_zone  # noqa: E402
import g2_rear_body  # noqa: E402
import g3_floor  # noqa: E402
import g4_wings  # noqa: E402
import g5_running_gear  # noqa: E402

GROUPS = (common, g1_driver_zone, g2_rear_body, g3_floor, g4_wings, g5_running_gear)
KEY_ORDER = (
    "_meta", "planes", "pose", "scale", "envelope", "design_language", "wheels", "nose_chassis", "cockpit", "halo",
    "mirrors", "sidepods", "engine_cover", "fin", "cameras", "floor", "diffuser", "front_wing", "rear_wing", "tail",
    "exhaust", "suspension", "wheel_bodywork", "numbers", "livery", "lod", "budgets", "acceptance",
)
EOL = {"lf": "\n", "crlf": "\r\n"}


class DesignError(ValueError):
    """The section modules do not compose into one design (a key owned twice, missing or not in KEY_ORDER)."""


def owners():
    """{section key: owning module name}; raises DesignError unless every KEY_ORDER key has exactly one owner."""
    own = {}
    for mod in GROUPS:
        name = mod.__name__
        for key in mod.S:
            if key in own:
                raise DesignError(f"section {key!r} is defined by both {own[key]} and {name}")
            own[key] = name
    missing = [k for k in KEY_ORDER if k not in own]
    extra = [k for k in own if k not in KEY_ORDER]
    if missing or extra:
        raise DesignError(f"KEY_ORDER mismatch: missing {missing}, not in KEY_ORDER {extra}")
    return own


def variants():
    out = {}
    for mod in GROUPS:
        for name, fn in getattr(mod, "VARIANTS", {}).items():
            if name in out:
                raise DesignError(f"variant {name!r} is defined twice")
            out[name] = fn
    return out


def compose(variant=None):
    """The design dict in KEY_ORDER (deep copies: the section modules are never mutated)."""
    own = owners()
    by_name = {mod.__name__: mod for mod in GROUPS}
    design = {key: copy.deepcopy(by_name[own[key]].S[key]) for key in KEY_ORDER}
    if variant:
        table = variants()
        if variant not in table:
            raise DesignError(f"unknown variant {variant!r}; known: {sorted(table)}")
        table[variant](design)
    return design


def render(design, eol="lf"):
    """The exact bytes of the design JSON."""
    return json.dumps(design, ensure_ascii=False, indent=1).replace("\n", EOL[eol]).encode("utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="make_design.py", description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, help="design JSON to write (a build folder, never the repository)")
    ap.add_argument("--variant", default=None, help=f"apply a decision-package variant: {sorted(variants())}")
    ap.add_argument("--eol", default="lf", choices=sorted(EOL))
    a = ap.parse_args(argv)
    data = render(compose(a.variant), a.eol)
    target = Path(a.out)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    label = f"variant {a.variant}" if a.variant else "design"
    print(f"wrote {label} {target} {len(data)} bytes eol={a.eol} sha256={hashlib.sha256(data).hexdigest()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
