"""Padok P26 generator package (procedural 2026-regulation car for the padok.bg racing game).

Pure-numpy modules (spec, precheck, frame, mesh, section, loft, sweep, registry, parts) never import bpy, so they
also run under a plain Python interpreter; export.py, render.py and build_car.py drive Blender.
"""

__version__ = "0.2.0-w1"


class BuildContext:
    """Everything build_car.py hands to the build stages and to the validator hook p26.validate.run(ctx).

    spec      spec.Spec: .d (p26_design.json), .regs (envelopes), .sha256, .top_z(), .arc_max()
    frame     frame.Frame: rake pose, fixed gameScale (.s = game m per mm) and the bbox-centre x_mid; .to_game(P) / .to_blender(P)
    args      parsed command-line options (paths: spec, regs, out, report, renders, blend, bbox_json)
    nodes     {lod: {node_name: mesh.MeshData}} in FIA mm; lod is 0, 1, 2 or "proxy". Hub-local wheel nodes are
              still in FIA mm here; export.py makes them hub-local in the game frame.
    preview   {name: MeshData}: review-only geometry (suspension links at LOD0, helmet), never exported
    part_stats list of per-part, per-LOD dicts (time, tris, shells, closed, min volume, bbox)
    anchors   FIA-frame anchor data gathered by the parts (hinges, stacks, links, exhaust, halo)
    objects   {node_name: bpy object} once the scene is built (validators may read the evaluated meshes)
    glb       dict from export.inspect_glb (per-node bbox in the game frame, COLOR_0 decode, accessor types)
    report    the report dict being assembled; a validator may add its own section
    cache     scratch shared between builders (e.g. the cockpit tub for the rear body)
    """

    def __init__(self, spec, args, frame):
        self.spec = spec
        self.args = args
        self.frame = frame
        self.nodes = {}
        self.preview = {}
        self.part_stats = []
        self.anchors = {}
        self.objects = {}
        self.glb = {}
        self.report = {}
        self.cache = {}
        self.warnings = []
        self.timings = {}

    def lookup_md(self, object_name):
        """MeshData behind a scene object name (node name, or review_<preview name>)."""
        if object_name.startswith("review_"):
            return self.preview.get(object_name[len("review_"):])
        for nodes in self.nodes.values():
            if object_name in nodes:
                return nodes[object_name]
        return None

    def warn(self, where, msg):
        self.warnings.append({"where": where, "msg": msg})
        print(f"WARN [{where}] {msg}")
