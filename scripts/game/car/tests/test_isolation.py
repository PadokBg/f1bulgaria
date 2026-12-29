"""Isolation checks for parallel group work (plain Python 3.11+, no Blender, no numpy):

    python -B scripts/game/car/tests/test_isolation.py [<a FULL build's validate_report.json>]

- Parts (p26/selection.py): every BUILDERS entry (read from p26/parts with ast, nothing imported) belongs to exactly
  one group; group context parts and PART_DEPS name real parts; resolve_parts keeps BUILDERS order, adds build
  dependencies and group context, and rejects unknown names.
- Rule prefixes: group names expand, 'all' / 'none', plain string-prefix semantics.
- Rule-function selection: rule_literals on synthetic sources (plain literals, f-string heads).
- With a full build's validate_report.json (meta.rule_functions, written since the wave-1 prep): every rule id selects
  the function that emitted it, so a --validate-subset can never silently drop a rule, and every group rule prefix
  matches at least one real rule id.
Exit 1 on any failure; nothing is written.
"""
import ast
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo

CAR = Path(__file__).resolve().parents[1]
P26 = CAR / "p26"
sys.path.insert(0, str(P26))

import selection as SEL  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


def builder_names():
    """BUILDERS order from p26/parts/__init__.py and each module's NAME, by ast (no numpy import)."""
    tree = ast.parse((P26 / "parts" / "__init__.py").read_text(encoding="utf-8"))
    mods = next(n.value for n in tree.body if isinstance(n, ast.Assign) and n.targets[0].id == "BUILDERS")
    names = []
    for elt in mods.elts:
        sub = ast.parse((P26 / "parts" / f"{elt.id}.py").read_text(encoding="utf-8"))
        names.append(next(n.value.value for n in sub.body if isinstance(n, ast.Assign)
                          and getattr(n.targets[0], "id", None) == "NAME"))
    return names


def rule_function_sources():
    """{function name: [closure source, ...]} of the top-level functions of the validator rule modules (validate.py's
    imports, including G3's validate_floor.py since wave 1), with the same-module helpers they call
    (selection.function_closure_source, as validate.py selects them)."""
    out = {}
    for mod in ("validate_regs.py", "validate_clauses.py", "validate_checks.py", "validate_floor.py"):
        src = (P26 / mod).read_text(encoding="utf-8")
        for node in ast.parse(src).body:
            if isinstance(node, ast.FunctionDef):
                out.setdefault(node.name, []).append(SEL.function_closure_source(src, node.name))
    return out


def main():
    names = builder_names()
    owned = [p for g in SEL.GROUPS.values() for p in g["parts"]]
    check("every builder belongs to exactly one group", sorted(owned) == sorted(names),
          f"builders {len(names)}, owned {len(owned)}")
    known = set(names) | set(SEL.PSEUDO_PARTS)
    ctx_parts = {p for g in SEL.GROUPS.values() for p in g.get("context", ())}
    deps = {p for k, v in SEL.PART_DEPS.items() for p in (k, *v)}
    check("group context parts and PART_DEPS name real parts", ctx_parts <= known and deps <= known,
          f"{sorted((ctx_parts | deps) - known)}")
    check("a group never lists its own part as context",
          all(not set(g.get("context", ())) & set(g["parts"]) for g in SEL.GROUPS.values()))

    full, added = SEL.resolve_parts("all", names)
    check("'all' is every builder plus the shadow proxy, nothing added",
          full == names + list(SEL.PSEUDO_PARTS) and added == {"context": [], "dependencies": []})
    parts, added = SEL.resolve_parts("rear_body", names)
    check("a part brings its build dependencies (rear_body -> cockpit), in BUILDERS order",
          parts == ["cockpit", "rear_body"] and added == {"context": [], "dependencies": ["cockpit"]}, f"{parts} {added}")
    parts, added = SEL.resolve_parts("g2", names)
    want = set(SEL.GROUPS["g2_rear_body"]["parts"]) | set(SEL.GROUPS["g2_rear_body"]["context"]) | {"cockpit"}
    check("a group alias brings its parts, its context and their dependencies",
          set(parts) == want and parts == [p for p in names if p in want]
          and added["context"] == sorted(SEL.GROUPS["g2_rear_body"]["context"]), f"{parts} {added}")
    parts_long, _ = SEL.resolve_parts("g2_rear_body", names)
    check("g2 and g2_rear_body select the same parts", parts_long == parts)
    parts, added = SEL.resolve_parts("g4,halo", names)
    check("groups and part names mix", "halo" in parts and "front_wing" in parts and "nose_chassis" in parts, f"{parts}")
    try:
        SEL.resolve_parts("g9", names)
        check("an unknown part or group is rejected", False)
    except SEL.SelectionError:
        check("an unknown part or group is rejected", True)
    for g, spec in SEL.GROUPS.items():
        p, _ = SEL.resolve_parts(g, names)
        check(f"{g} is a partial build (never the whole car by accident)", set(p) != set(names) | set(SEL.PSEUDO_PARTS))

    check("rule prefixes: all -> None, none -> [], default -> None",
          SEL.rule_prefixes("all") is None and SEL.rule_prefixes("none") == [] and SEL.rule_prefixes(None) is None)
    check("rule prefixes: a group name expands to its rules, duplicates dropped",
          SEL.rule_prefixes("g4,REG.FW") == list(SEL.GROUPS["g4_wings"]["rules"]))
    check("wants_rule is a plain string prefix", SEL.wants_rule("REG.FW.PROFILES_RV_CORNER", ["REG.FW.PROFILES"])
          and not SEL.wants_rule("REG.RW.HINGE", ["REG.FW"]) and SEL.wants_rule("anything", None))

    src = "def f(ctx):\n    ctx.add('REG.FW.HINGE', g)\n    ctx.add(f'MESH.{n}.MANIFOLD', g)\n    t = f'REG.RW.X_{m}'\n"
    check("rule_literals: plain ids and f-string heads", SEL.rule_literals(src) == {"REG.FW.HINGE", "MESH.", "REG.RW.X_"},
          f"{SEL.rule_literals(src)}")
    check("wants_function: an f-string head selects a longer prefix", SEL.wants_function(src, ["MESH.body"]))
    check("wants_function: an unrelated prefix skips the function", not SEL.wants_function(src, ["REG.NOSE"]))
    check("wants_function: a function without rule literals always runs", SEL.wants_function("def g(ctx): pass", ["X"]))
    mod = ("def rule(ctx):\n    helper(ctx)\n\n\ndef helper(ctx):\n    ctx.add('REG.NOSE.XPLANE_CONCAVE', g)\n\n\n"
           "def other():\n    'REG.FW.X'\n")
    closure = SEL.function_closure_source(mod, "rule")
    check("function_closure_source follows same-module helper calls (and nothing else)",
          SEL.wants_function(closure, ["REG.NOSE.XPLANE_CONCAVE"]) and "REG.FW.X" not in closure)

    if len(sys.argv) > 1:
        rep = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
        rf = rep.get("meta", {}).get("rule_functions") or {}
        check("the report maps rule ids to functions (a full build since the wave-1 prep)",
              bool(rf) and rep["meta"].get("subset") is None, f"{len(rf)} rule ids")
        sources = rule_function_sources()
        missing = [f"{rid} <- {fn}" for rid, fn in rf.items()
                   if not any(SEL.wants_function(s, [rid]) for s in sources.get(fn, []))]
        check("every rule id selects the function that emitted it", not missing, f"{missing[:5]}")
        ids = [r["id"] for r in rep["rules"]]
        for g, spec in SEL.GROUPS.items():
            dead = [p for p in spec["rules"] if not any(i.startswith(p) for i in ids)]
            check(f"{g}: every rule prefix matches a real rule id", not dead, f"{dead}")
    print(f"{'FAIL' if bad else 'PASS'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
