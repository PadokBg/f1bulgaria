# SPDX-License-Identifier: GPL-3.0-or-later
"""P26 full-envelope validator (spec §5.5: Regulations, Steering and heave, Mesh, Game frame, Budgets, Palette).

In the build:   from p26 import validate; report = validate.run({'design': ..., 'regs': ..., 'report': path, ...})
Standalone:     blender -b car.blend --python scripts/game/car/p26/validate.py -- --regs <envelopes.json>
                    --design <p26_design.json> --report <report.json> [--frame auto|fia|fia_m|game] [--glb packed.glb]
                    [--pov pov_metrics.json] [--only Regulations,Mesh] [--rules REG.FW,g4_wings]

ctx keys for run(): design (dict or path), regs (dict or path), report (path, optional), frame ('auto' default),
glb (path), pov (path to the POV harness metrics JSON, merged as group "Composite POV"), only (list of groups),
rules (rule-id prefixes and/or group names, p26/selection.py: only the rule functions that can emit a matching id run and
only matching results are kept; the coverage rules VALIDATOR.* run only when a prefix asks for them, because a subset
cannot cover every clause - meta.subset records the prefixes),
scene (bpy scene, default the context scene), build (the generator's BuildContext: its nodes[lod][name].src per-face
part tags resolve sub-parts inside merged nodes such as `body`; without it the resolver falls back to object names
and a `padok_part` FACE attribute + `padok_part_names` table, else the part-level rules SKIP).

Meshes are found by node name (spec §3.2) and sub-parts by the resolver in validate_scene.py. Every rule
reports id, measured value, limit, status PASS / FAIL / WARN / SKIP (SKIP carries the reason). Each rule
names the envelope keys it covers; the report lists every envelope leaf and the rules that cover it.
Exit code (standalone): 1 on any FAIL, else 0.
"""
import json
import os
import sys
import time
import traceback

sys.dont_write_bytecode = True  # the repo's .gitignore has no __pycache__ rule

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpy  # noqa: E402

import validate_checks as VC  # noqa: E402
import validate_clauses as VCL  # noqa: E402
import validate_floor as VF  # noqa: E402  (W1 G3: the floor appendix rules)
import validate_regs as VR  # noqa: E402
import validate_scene as VS  # noqa: E402

import inspect  # noqa: E402

import selection as SEL  # noqa: E402
from validate_clauses import RULE_CLAUSES  # noqa: E402

GROUP_ORDER = ['Regulations', 'Spec', 'Steering and heave', 'Mesh', 'Game frame', 'Budgets', 'Palette', 'Composite POV', 'Validator']


def _load(v):
    if isinstance(v, dict):
        return v
    with open(v, encoding='utf-8') as fh:
        return json.load(fh)


def _jsonable(v):
    import numpy as np
    if isinstance(v, dict):
        return {str(k): _jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    if isinstance(v, np.ndarray):
        return _jsonable(v.tolist())
    if isinstance(v, (np.floating,)):
        v = float(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.bool_,)):
        return bool(v)
    if isinstance(v, float):
        if v != v or v in (float('inf'), float('-inf')):
            return None
        return round(v, 4)
    return v


def _leaves(d, prefix=''):
    out = []
    for k, v in d.items():
        if k.startswith('_'):
            continue
        p = f'{prefix}/{k}' if prefix else k
        if isinstance(v, dict):
            out += _leaves(v, p)
        else:
            out.append(p)
    return out


class Ctx:
    def __init__(self, scene, design, regs, options):
        self.scene = scene
        self.design = design
        self.regs = regs
        self.options = options
        self.results = []
        self.covered = {}
        self.clause_hits = {}

    @staticmethod
    def ok(cond, soft=False):
        return 'PASS' if cond else ('WARN' if soft else 'FAIL')

    def add(self, rid, group, title, status, value=None, limit=None, unit='mm', detail='', env=(), soft=False, clauses=()):
        """One rule result. `clauses` names the regulation clauses (ids of regs['clauses'], e.g. 'C3.11.6.b.i') the rule
        checks; W0-D coverage is per clause, not per envelope leaf (review: leaf names are not clauses)."""
        envs = [env] if isinstance(env, str) else list(env or [])
        for e in envs:
            self.covered.setdefault(e, []).append(rid)
        cl = [clauses] if isinstance(clauses, str) else list(clauses or [])
        cl = cl or RULE_CLAUSES.get(rid, [])
        for c in cl:
            self.clause_hits.setdefault(c, []).append((rid, status))
        self.results.append({'id': rid, 'group': group, 'title': title, 'status': status, 'value': _jsonable(value),
                             'limit': _jsonable(limit), 'unit': unit, 'detail': detail, 'soft': bool(soft), 'envelopes': envs,
                             'clauses': cl})


def clause_coverage(ctx):
    """W0-D: every clause of regs['clauses'] (the audited C3 / C12 / C14 / C8.16 clause list) must be either checked by
    at least one rule result, or carry an explicit status with a reason (not_applicable, cad_not_public, design_data,
    not_modelled, gap). Returns the per-clause table; adds VALIDATOR.CLAUSE_COVERAGE and VALIDATOR.CLAUSE_GAPS."""
    reg = ctx.regs.get('clauses') or {}
    table, unchecked, gaps, unknown = {}, [], [], []
    for cid in sorted(reg):
        c = reg[cid]
        hits = ctx.clause_hits.get(cid, [])
        st = c.get('status', 'rule')
        row = {'ref': c.get('ref'), 'line': c.get('line'), 'status': st, 'rules': sorted({h[0] for h in hits}),
               'results': sorted({h[1] for h in hits}), 'note': c.get('note', '')}
        table[cid] = row
        if st == 'rule' and not hits:
            unchecked.append(cid)
        if st in ('gap', 'not_modelled', 'cad_not_public'):
            gaps.append(cid)
    for cid in sorted(ctx.clause_hits):
        if cid not in reg:
            unknown.append(cid)
    counts = {}
    for row in table.values():
        counts[row['status']] = counts.get(row['status'], 0) + 1
    checked = sum(1 for r in table.values() if r['rules'])
    ctx.add('VALIDATOR.CLAUSE_COVERAGE', 'Validator', 'Every audited clause marked "rule" has at least one rule result',
            Ctx.ok(not unchecked and not unknown), {'clauses': len(table), 'checked_by_rules': checked, 'by_status': counts},
            {'unchecked_rule_clauses': 0, 'unknown_clause_ids': 0}, unit='clauses',
            detail=(f'unchecked: {unchecked}; ' if unchecked else '') + (f'rules cite unknown clause ids: {unknown}' if unknown else ''))
    ctx.add('VALIDATOR.CLAUSE_GAPS', 'Validator', 'Clauses the model does not implement or the validator cannot check '
            '("green" = green on the audited clauses, not full regulation compliance)', 'WARN' if gaps else 'PASS', len(gaps), 0,
            unit='clauses', detail='; '.join(f'{g}: {reg[g].get("note", "")[:90]}' for g in gaps), soft=True)
    return table


def coverage(ctx):
    leaves = _leaves({k: v for k, v in ctx.regs.items() if k != 'clauses'})
    table = {}
    for leaf in leaves:
        rules = []
        for path, rids in ctx.covered.items():
            if leaf == path or leaf.startswith(path + '/'):
                rules += rids
        table[leaf] = sorted(set(rules))
    missing = [k for k, v in table.items() if not v]
    ctx.add('VALIDATOR.ENVELOPE_COVERAGE', 'Validator', 'Every envelope leaf in regs_2026_envelopes.json has a rule',
            Ctx.ok(not missing), len(leaves) - len(missing), len(leaves), unit='leaves', detail=f'uncovered: {missing}' if missing else '')
    return table


def merge_pov(ctx, path):
    try:
        data = _load(path)
    except Exception as exc:
        ctx.add('POV.INGEST', 'Composite POV', 'POV harness metrics', 'SKIP', detail=f'cannot read {path}: {exc}')
        return
    for r in data.get('rules', []):
        ctx.add(r['id'], 'Composite POV', r.get('title', r['id']), r.get('status', 'SKIP'), r.get('value'), r.get('limit'), r.get('unit', ''),
                r.get('detail', ''), soft=r.get('soft', False))


def run(ctx_in=None):
    """Validate the current Blender scene. Returns the report dict (also written to ctx['report'] when given)."""
    ctx_in = dict(ctx_in or {})
    t0 = time.time()
    design = _load(ctx_in['design'])
    regs = _load(ctx_in['regs'])
    scene = VS.Scene({'frame': ctx_in.get('frame', 'auto'), 'scene': ctx_in.get('scene'), 'build': ctx_in.get('build')})
    ctx = Ctx(scene, design, regs, ctx_in)
    only = set(ctx_in.get('only') or [])
    prefixes = SEL.rule_prefixes(ctx_in.get('rules'))
    timings = {}
    rule_functions = {}  # rule id -> the function that emitted it (tests/test_isolation.py checks the subset selection)
    groups = [('Regulations', VR.RULES + VCL.RULES + VF.RULES)] + [(None, VC.CHECKS)]
    for label, fns in groups:
        for fn in fns:
            name = fn.__name__
            # W1 integration: G5's steer_running_gear and the links check emit 'Steering and heave' rules too (they were
            # filed under 'Regulations' here, so --only 'Steering and heave' skipped them)
            grp_of = {'steer_heave': 'Steering and heave', 'steer_running_gear': 'Steering and heave',
                      'link_clearance': 'Steering and heave', 'mesh': 'Mesh', 'game_frame': 'Game frame', 'budgets': 'Budgets',
                      'palette': 'Palette'}.get(name, label or 'Regulations')
            if only and grp_of not in only:
                continue
            if prefixes is not None and not SEL.wants_function(
                    SEL.function_closure_source(inspect.getsource(sys.modules[fn.__module__]), name), prefixes):
                continue
            t = time.time()
            n0 = len(ctx.results)
            try:
                fn(ctx)
            except Exception as exc:  # a crashing rule must not hide the others
                ctx.add(f'VALIDATOR.ERROR.{name}', 'Validator', f'rule function {name} raised', 'FAIL',
                        detail=f'{type(exc).__name__}: {exc} | {traceback.format_exc(limit=3)[-600:]}')
            for r in ctx.results[n0:]:
                rule_functions.setdefault(r['id'], name)
            timings[name] = round(time.time() - t, 2)
    if ctx_in.get('pov'):
        merge_pov(ctx, ctx_in['pov'])
    if prefixes is not None:
        # a crashed selected function stays visible (VALIDATOR.ERROR.*); every other result must match a prefix
        ctx.results = [r for r in ctx.results if SEL.wants_rule(r['id'], prefixes) or r['id'].startswith('VALIDATOR.ERROR.')]
    table, ctable = {}, {}
    if prefixes is None or any(p.startswith('VALIDATOR') or 'VALIDATOR'.startswith(p) for p in prefixes):
        table = coverage(ctx)
        ctable = clause_coverage(ctx)
    summary = {s: sum(1 for r in ctx.results if r['status'] == s) for s in ('PASS', 'FAIL', 'WARN', 'SKIP')}
    by_group = {}
    for r in ctx.results:
        g = by_group.setdefault(r['group'], {'PASS': 0, 'FAIL': 0, 'WARN': 0, 'SKIP': 0})
        g[r['status']] += 1
    report = {
        'meta': {'validator': 'p26/validate.py', 'blender': bpy.app.version_string, 'blend': bpy.data.filepath or None,
                 'frame': scene.frame.describe(), 'notes': scene.notes, 'seconds': round(time.time() - t0, 1), 'timings': timings,
                 'subset': prefixes, 'rule_functions': rule_functions,
                 'design_version': design.get('_meta', {}).get('spec_version'), 'nodes_found': sorted(
                     n for n in VS.NODES_LOD0 + VS.NODES_LOD1 + VS.NODES_LOD2 + [VS.NODE_PROXY, VS.NODE_ROOT] + [f'wheel_{w}' for w in VS.WHEELS]
                     if scene.node(n) is not None)},
        'summary': summary,
        'by_group': {g: by_group[g] for g in GROUP_ORDER if g in by_group},
        'rules': sorted(ctx.results, key=lambda r: (GROUP_ORDER.index(r['group']) if r['group'] in GROUP_ORDER else 99)),
        'envelope_coverage': table,
        'clause_coverage': ctable,
    }
    if ctx_in.get('report'):
        os.makedirs(os.path.dirname(os.path.abspath(ctx_in['report'])), exist_ok=True)
        with open(ctx_in['report'], 'w', encoding='utf-8') as fh:
            json.dump(report, fh, indent=1, ensure_ascii=False)
    return report


def _cli():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    import argparse
    ap = argparse.ArgumentParser(prog='validate.py')
    ap.add_argument('--regs', required=True)
    ap.add_argument('--design', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--frame', default='auto')
    ap.add_argument('--glb')
    ap.add_argument('--pov')
    ap.add_argument('--only', default='')
    ap.add_argument('--rules', default='all', help='rule-id prefixes and/or group names (p26/selection.py), default all')
    a = ap.parse_args(argv)
    print('BLENDER', bpy.app.version_string)
    rep = run({'regs': a.regs, 'design': a.design, 'report': a.report, 'frame': a.frame, 'glb': a.glb, 'pov': a.pov,
               'only': [s for s in a.only.split(',') if s], 'rules': a.rules})
    for r in rep['rules']:
        if r['status'] in ('FAIL', 'WARN'):
            print(f"{r['status']:4s} {r['id']}: {r['title']} | value={json.dumps(r['value'], ensure_ascii=False)[:160]} "
                  f"limit={json.dumps(r['limit'], ensure_ascii=False)[:80]} {r['detail'][:200]}")
    print('SUMMARY', json.dumps(rep['summary']), 'by group', json.dumps(rep['by_group']), f"frame={rep['meta']['frame']['kind']}",
          f"{rep['meta']['seconds']} s -> {a.report}")
    return 1 if rep['summary']['FAIL'] else 0


if __name__ == '__main__':
    code = _cli()
    sys.stdout.flush()
    # blender -b ... --python keeps running after the script; exit with the verdict.
    os._exit(code)
