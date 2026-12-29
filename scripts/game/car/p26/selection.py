"""Selection for isolated, parallel work: which parts a build makes and which validator rules it runs.

Pure Python (no bpy, no numpy): build_car.py, p26/validate.py and the tests share it.

Groups (wave 1): each group owns a design module (scripts/game/car/design/<group>.py), the parts built from it and a
default set of validator rule-id prefixes. `--parts g2` (or `g2_rear_body`) builds that group's parts, its CONTEXT
parts (other groups' parts its rules measure against, e.g. the floor that must hide the tail from below) and their
build dependencies; `--validate-subset g2` runs that group's rules. Tokens can be mixed: `--parts g4,halo`. Listing
part names instead of a group builds exactly those parts (+ build dependencies), without context.

Rule prefixes are plain string prefixes of the rule id ('REG.FW' matches 'REG.FW.PROFILES_RV_CORNER'). A validator rule
FUNCTION runs when a rule-id literal in its source is compatible with a prefix (see wants_function); its results are
then filtered by the prefixes, so a function that emits several rules never leaks the others into a subset report.
"""
import ast
import functools
import re

GROUPS = {
    "g1_driver_zone": {
        "design": ("nose_chassis", "cockpit", "halo", "mirrors"),
        "parts": ("nose_chassis", "cockpit", "controls", "halo", "mirrors"),  # controls: W2 gate fix r2 (wheel + dash)
        "context": ("rear_body",),  # REG.MIRROR.STAYS: the rear stay must intersect the sidepod
        "rules": ("REG.NOSE", "REG.CHASSIS", "REG.COCKPIT", "REG.HEADREST", "REG.HELMET", "REG.HALO", "REG.MIRROR",
                  "REG.CAM.POS1", "REG.CAM.POS2", "REG.COMPONENT", "REG.SAFETY_DECAL", "REG.OVERALL.NOSE_TIP_X"),
    },
    "g2_rear_body": {
        "design": ("sidepods", "engine_cover", "fin", "tail", "exhaust"),
        "parts": ("rear_body", "inlet_cowl", "engine_cover_airbox", "fin", "tail_lights", "exhaust"),
        "context": ("floor", "diffuser"),  # REG.TAIL.FROM_BELOW, REG.ASSEMBLY.EC_FROM_BELOW, REG.SIDEPOD.BOARD_GAP
        "rules": ("REG.SIDEPOD", "REG.EC", "REG.ROLL_HOOP", "REG.TAIL", "REG.EXHAUST", "REG.CAM.POS3", "REG.CAM.POS4",
                  "REG.CAM.POS6", "REG.COMPONENT", "REG.ASSEMBLY.EC_FROM_BELOW", "REG.OVERALL.REAR_MOST_X", "SPEC.INLET"),
    },
    "g3_floor": {
        "design": ("floor", "diffuser"),
        "parts": ("floor", "diffuser"),
        "context": ("rear_body",),  # REG.SIDEPOD.BOARD_GAP
        "rules": ("REG.FLOOR", "REG.DIFFUSER", "REG.SIDEPOD.BOARD_GAP"),
    },
    "g4_wings": {
        "design": ("front_wing", "rear_wing"),
        "parts": ("front_wing", "rear_wing"),
        "context": ("nose_chassis",),  # REG.ASSEMBLY.FW_NOSE, REG.FW.FLAP_CLEARANCE, REG.FW.PYLON_HIDDEN_BELOW
        "rules": ("REG.FW", "REG.RW", "REG.ASSEMBLY.FW_NOSE"),
    },
    "g5_running_gear": {
        "design": ("wheels", "suspension", "wheel_bodywork"),
        "parts": ("wheels", "uprights", "suspension"),
        # STEER.*: the body within 700 mm of each hub (validate_checks.steer_heave)
        "context": ("nose_chassis", "front_wing", "floor", "rear_body", "diffuser", "rear_wing", "tail_lights", "exhaust"),
        "rules": ("REG.WHEELS", "REG.SUSPENSION_FAIRINGS", "STEER", "SPEC.WIDTH_TYRES"),
    },
}
# Checked on the wave-1 prep build (full build vs --parts gN --validate-subset gN --frame-report <full>): with its
# context every group gets the full build's status on every rule, and the same value too, except
# REG.COMPONENT.SECTIONS (shared by g1 / g2: it measures only the components that are built) and, for g4 at --lod 0,
# the rules that read the LOD-dependent FW anchors (see build_car.py; --lod all matches exactly).
ALIASES = {name.split("_", 1)[0]: name for name in GROUPS}  # g1 -> g1_driver_zone, ...

# Build dependencies: parts whose output another part's builder reads. rear_body takes the cockpit tub from
# ctx.cache["tub"] (it can rebuild the tub itself, but building the cockpit keeps the full build's code path and gives
# the Mid Chassis / REG.COMPONENT rules their tub).
PART_DEPS = {"rear_body": ("cockpit",)}
PSEUDO_PARTS = ("shadow_proxy",)  # built by build_car.py after the LODs (cast-only proxy), not a BUILDERS entry


class SelectionError(ValueError):
    """An unknown part, group or empty selection."""


def _tokens(spec):
    if spec is None:
        return []
    if isinstance(spec, str):
        spec = spec.split(",")
    return [t.strip() for t in spec if t and t.strip()]


def group_name(token):
    return ALIASES.get(token, token) if ALIASES.get(token, token) in GROUPS else None


def resolve_parts(spec, all_parts):
    """Part names to build, in `all_parts` (BUILDERS) order, plus PSEUDO_PARTS requested. Returns (parts, added):
    `added` = {"context": group context parts, "dependencies": build dependencies} that were not asked for by name or
    as a group's own part. None / 'all' -> every part (a full build)."""
    toks = _tokens(spec)
    if not toks or toks == ["all"]:
        return list(all_parts) + list(PSEUDO_PARTS), {"context": [], "dependencies": []}
    known = set(all_parts) | set(PSEUDO_PARTS)
    asked, context = [], []
    for t in toks:
        g = group_name(t)
        if g:
            asked += list(GROUPS[g]["parts"])
            context += list(GROUPS[g].get("context", ()))
        elif t in known:
            asked.append(t)
        else:
            raise SelectionError(f"unknown part or group {t!r}; parts: {sorted(known)}; groups: "
                                 f"{sorted(GROUPS)} (or {sorted(ALIASES)})")
    want = set(asked) | set(context)
    stack = list(want)
    while stack:
        for dep in PART_DEPS.get(stack.pop(), ()):
            if dep not in want:
                want.add(dep)
                stack.append(dep)
    ordered = [p for p in all_parts if p in want] + [p for p in PSEUDO_PARTS if p in want]
    ctx_only = sorted(set(context) - set(asked))
    return ordered, {"context": ctx_only, "dependencies": sorted(want - set(asked) - set(ctx_only))}


def rule_prefixes(spec):
    """None = every rule; [] = no validation; else the rule-id prefixes (group names expand to their rules)."""
    toks = _tokens(spec)
    if not toks or toks == ["all"]:
        return None
    if toks == ["none"]:
        return []
    out = []
    for t in toks:
        g = group_name(t)
        for p in (GROUPS[g]["rules"] if g else (t,)):
            if p not in out:
                out.append(p)
    return out


def wants_rule(rule_id, prefixes):
    return prefixes is None or any(rule_id.startswith(p) for p in prefixes)


# A rule-id literal in a rule function's source: 'REG.FW.HINGE', or the constant head of an f-string such as
# f'MESH.{n}.MANIFOLD' ('MESH.') or f'REG.FW.PROFILES_RV_{mode.upper()}' ('REG.FW.PROFILES_RV_').
_RID = re.compile(r"""(f?)(['"])((?:REG|SPEC|MESH|GAME|BUDGET|PALETTE|STEER|POV|VALIDATOR)\.[^'"]*)\2""")


def rule_literals(source):
    """Rule-id heads found in a function's source (an f-string literal is cut at its first '{')."""
    heads = set()
    for m in _RID.finditer(source):
        lit = m.group(3)
        if m.group(1) and "{" in lit:
            lit = lit[:lit.index("{")]
        heads.add(lit)
    return heads


@functools.lru_cache(maxsize=8)
def _top_level_defs(module_source):
    tree = ast.parse(module_source)
    return {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}


def function_closure_source(module_source, name):
    """Source of top-level function `name` plus every top-level function of the same module it calls, transitively:
    rule functions hand some of their ids to helpers (nose_chassis -> nose_curvature emits REG.NOSE.XPLANE_CONCAVE)."""
    defs = _top_level_defs(module_source)
    if name not in defs:
        return ""
    seen, stack = [], [name]
    while stack:
        fn = stack.pop()
        if fn in seen:
            continue
        seen.append(fn)
        for node in ast.walk(defs[fn]):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in defs:
                stack.append(node.func.id)
    return "\n".join(ast.get_source_segment(module_source, defs[fn]) for fn in seen)


def wants_function(source, prefixes):
    """Should a rule function with this source run for `prefixes`? A function with no rule-id literal always runs
    (it may take its ids from a table), so a subset never silently drops a rule; its results are filtered anyway."""
    if prefixes is None:
        return True
    heads = rule_literals(source)
    if not heads:
        return True
    return any(h.startswith(p) or p.startswith(h) for h in heads for p in prefixes)
