"""Loads and sanity-checks the two JSON sources of the generator and hashes them.

p26_design.json is the single parametric source (written by make_design.py, never by hand);
regs_2026_envelopes.json holds the FIA 2026 Section C envelopes. Both are FIA-frame millimetres.
Pure Python: no bpy, so the precheck and the unit helpers also run under a plain interpreter.
"""
import hashlib
import json
import math
from pathlib import Path

REQUIRED_DESIGN_KEYS = (
    "_meta", "planes", "pose", "scale", "envelope", "wheels", "nose_chassis", "cockpit", "halo", "mirrors",
    "sidepods", "engine_cover", "fin", "cameras", "floor", "diffuser", "front_wing", "rear_wing", "tail", "exhaust",
    "suspension", "wheel_bodywork", "numbers", "livery", "lod", "budgets",
)
REQUIRED_REGS_KEYS = (
    "planes_abs_X", "legality_setup", "wheels", "overall", "nose_and_chassis", "halo", "roll_hoop", "engine_cover_RV",
    "floor", "front_wing", "rear_wing", "tail_and_exhaust",
)


class SpecError(ValueError):
    """The design or regulation JSON is missing something the generator needs."""


class Spec:
    """Both JSON documents plus their hashes and the shared analytic helpers (top line, interpolation)."""

    def __init__(self, design_path, regs_path):
        self.design_path = Path(design_path)
        self.regs_path = Path(regs_path)
        design_bytes = self.design_path.read_bytes()
        regs_bytes = self.regs_path.read_bytes()
        self.d = json.loads(design_bytes.decode("utf-8"))
        self.regs = json.loads(regs_bytes.decode("utf-8"))
        self.sha256 = hashlib.sha256(design_bytes).hexdigest()
        self.regs_sha256 = hashlib.sha256(regs_bytes).hexdigest()
        self._validate()
        top = self.d["nose_chassis"]["top_line"]
        self._arc = top["arc"]
        self._margin = top["margin"]
        self._coaming = top["coaming"]

    def _validate(self):
        missing = [k for k in REQUIRED_DESIGN_KEYS if k not in self.d]
        if missing:
            raise SpecError(f"p26_design.json is missing {missing}")
        missing = [k for k in REQUIRED_REGS_KEYS if k not in self.regs]
        if missing:
            raise SpecError(f"regs JSON is missing {missing}")
        top = self.d["nose_chassis"].get("top_line", {})
        for key in ("arc", "margin", "coaming"):
            if key not in top:
                raise SpecError(f"nose_chassis.top_line.{key} missing: re-run make_design.py (W0 writes the top-line "
                                "constants as data)")
        if "cockpit_entry_min" not in self.regs["nose_and_chassis"]:
            raise SpecError("regs nose_and_chassis.cockpit_entry_min missing (W0 renamed cockpit_opening_max): "
                            "re-run regs_layout.py")
        scale = self.d["scale"]
        if abs(scale["game_scale"] - scale["model_target_length_game"] / (scale["real_length_after_rake"] / 1000.0)) > 1e-5:
            raise SpecError("scale.game_scale disagrees with model_target_length_game / real_length_after_rake")

    # ---------------------------------------------------------------- nose top line (same maths as make_design.py)
    def arc_max(self, x):
        cx, cz = self._arc["centre_XZ"]
        return cz + math.sqrt(self._arc["R"] ** 2 - (x - cx) ** 2)

    def top_margin(self, x):
        m = self._margin
        x0, x1 = m["blend_X"]
        if x <= x0:
            return m["peak"] - m["k"] * (x - m["peak_X"]) ** 2
        if x <= x1:
            t = (x - x0) / (x1 - x0)
            p0, p1 = m["peak"] - m["k"] * (x0 - m["peak_X"]) ** 2, m["flat"]
            m0 = -2 * m["k"] * (x0 - m["peak_X"]) * (x1 - x0)
            h00, h10, h01 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t, -2 * t ** 3 + 3 * t ** 2
            return h00 * p0 + h10 * m0 + h01 * p1
        return m["flat"]

    def top_z(self, x, rounded=True):
        """Nose/chassis top at the centreline. Unrounded for geometry, rounded (0.1 mm) like the JSON stations."""
        if x > self._coaming["from_X"]:
            return self._coaming["Z"]
        z = self.arc_max(x) - self.top_margin(x)
        return round(z, 1) if rounded else z

    def summary(self):
        return {"design": str(self.design_path), "design_sha256": self.sha256, "regs": str(self.regs_path),
                "regs_sha256": self.regs_sha256, "spec_version": self.d["_meta"].get("spec_version")}


def interp(xs, ys, x):
    """Piecewise-linear interpolation, clamped at both ends (xs ascending; repeated xs allowed = a step)."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    for i in range(len(xs) - 1):
        if xs[i] <= x <= xs[i + 1]:
            if xs[i + 1] == xs[i]:
                return ys[i + 1]
            return ys[i] + (x - xs[i]) / (xs[i + 1] - xs[i]) * (ys[i + 1] - ys[i])
    return ys[-1]


def load(design_path, regs_path):
    return Spec(design_path, regs_path)
