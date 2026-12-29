"""Frame chain: FIA car frame (mm) -> legality rake pose (mm) -> game frame (m) -> Blender (m).

FIA: X rearward from the front axle, Y to the driver's right, Z up, Z = 0 the reference plane.
Rake pose: rotate about the lateral axis through the front contact line so both tyre contact lines lie on the
ground plane zr = 0 (legality setup: ground Z -47.5 at the front axle, -100 at the rear, rake 0.885 deg).
Game (glTF): +Z forward (nose), +Y up, +X driver's left, metres, ground y = 0, bounding-box centre at z = 0.
Blender: (x, y, z)_blender = (x, -z, y)_game; the glTF exporter's +Y-up conversion maps it back exactly.
All three maps are proper rotations (det +1), so face winding and outward normals survive them.
"""
import math

import numpy as np

# The spec's design frame centre (spec/game_frame.py; validate_scene.XMID_DESIGN): rake-pose x of the bbox centre from
# the design's extreme points. A full build fits x_mid from the LOD0 bounding box instead (W0-D: 1440.474, 0.03 mm
# off); a --parts build (a partial car has no meaningful bbox) uses a full build's report.frame, else this value.
DESIGN_X_MID_MM = 0.5 * (-1268.13 + 4149.14)


class Frame:
    def __init__(self, design):
        pose = design["pose"]
        self.wheelbase = float(design["envelope"]["wheelbase"])
        self.ground_front = float(pose["ground_Z_front"])
        self.ground_rear = float(pose["ground_Z_rear"])
        self.theta = math.atan((self.ground_front - self.ground_rear) / self.wheelbase)
        self.cos = math.cos(self.theta)
        self.sin = math.sin(self.theta)
        self.target_length_m = float(design["scale"]["model_target_length_game"])
        self.design_scale_per_m = float(design["scale"]["game_scale"])  # game m per real m
        self.s = None  # game metres per real mm, fitted from the bounding box
        self.x_mid = None  # rake-pose x of the bounding-box centre (mm)
        self.fit_info = None

    # ---------------------------------------------------------------- rake pose
    def rake(self, P):
        P = np.asarray(P, dtype=np.float64)
        dz = P[..., 2] - self.ground_front
        xr = P[..., 0] * self.cos - dz * self.sin
        zr = P[..., 0] * self.sin + dz * self.cos
        return np.stack([xr, P[..., 1], zr], axis=-1)

    def rake_dir(self, V):
        V = np.asarray(V, dtype=np.float64)
        xr = V[..., 0] * self.cos - V[..., 2] * self.sin
        zr = V[..., 0] * self.sin + V[..., 2] * self.cos
        return np.stack([xr, V[..., 1], zr], axis=-1)

    # ---------------------------------------------------------------- scale (fixed) and centre (from the bounding box)
    def fit(self, point_sets, x_mid=None, x_mid_source=None):
        """W0-D (lead decision): gameScale is FIXED at the design value (s = 0.849136, MODEL_TARGET_LENGTH 4.6, no
        RACE_VERSION bump); only the bounding-box centre comes from the geometry (rake-pose bbox over body + wheels).
        The resulting game length must be 4.600 +- 0.001 m (spec 5.5), which build_car.py checks on the GLB;
        `fitted_game_scale` (target length / bbox length) is reported for reference only.
        `x_mid` (mm) replaces the bbox centre: a partial (--parts) build takes it from a full build or the design."""
        lo, hi = math.inf, -math.inf
        for P in point_sets:
            if len(P) == 0:
                continue
            xr = self.rake(P)[:, 0]
            lo, hi = min(lo, float(xr.min())), max(hi, float(xr.max()))
        length_mm = hi - lo
        self.s = self.design_scale_per_m / 1000.0
        self.x_mid = 0.5 * (lo + hi) if x_mid is None else float(x_mid)
        fitted = self.target_length_m / length_mm * 1000.0
        self.fit_info = {
            "rake_deg": round(math.degrees(self.theta), 4),
            "bbox_xr_mm": [round(lo, 2), round(hi, 2)], "length_after_rake_mm": round(length_mm, 2),
            "game_scale": round(self.s * 1000.0, 6), "game_scale_source": "design (fixed, lead decision W0)",
            "design_game_scale": self.design_scale_per_m,
            "game_length_m": round(length_mm * self.s, 5),
            "fitted_game_scale": round(fitted, 6),
            "scale_delta_pct": round((fitted / self.design_scale_per_m - 1.0) * 100.0, 4),
            "x_mid_mm": round(self.x_mid, 3),
            "x_mid_mm_exact": self.x_mid,  # full precision: a --parts build reuses it (GLB placement to the last bit)
            "x_mid_source": x_mid_source or ("bbox" if x_mid is None else "argument"),
            "s_per_mm": self.s, "theta_rad": self.theta, "ground_Z_front": self.ground_front,
        }
        return self.fit_info

    def _need_fit(self):
        if self.s is None:
            raise RuntimeError("Frame.fit() must run before converting to the game frame")

    # ---------------------------------------------------------------- game / Blender
    def to_game(self, P):
        self._need_fit()
        R = self.rake(P)
        return np.stack([-R[..., 1] * self.s, R[..., 2] * self.s, (self.x_mid - R[..., 0]) * self.s], axis=-1)

    def dir_to_game(self, V):
        R = self.rake_dir(V)
        return np.stack([-R[..., 1], R[..., 2], -R[..., 0]], axis=-1)

    def offset_from_game(self, G):
        """A game-frame offset (metres) -> the FIA-frame offset (mm): inverse of dir_to_game, scaled by 1 / s."""
        self._need_fit()
        G = np.asarray(G, dtype=np.float64)
        xr, yr, zr = -G[..., 2] / self.s, -G[..., 0] / self.s, G[..., 1] / self.s
        return np.stack([xr * self.cos + zr * self.sin, yr, -xr * self.sin + zr * self.cos], axis=-1)

    def to_blender(self, P):
        return game_to_blender(self.to_game(P))

    def point_game(self, X, Y, Z):
        return [float(v) for v in self.to_game(np.array([[X, Y, Z]], dtype=np.float64))[0]]


def game_to_blender(G):
    G = np.asarray(G, dtype=np.float64)
    return np.stack([G[..., 0], -G[..., 2], G[..., 1]], axis=-1)


def blender_to_game(B):
    B = np.asarray(B, dtype=np.float64)
    return np.stack([B[..., 0], B[..., 2], -B[..., 1]], axis=-1)
