"""Part builders. Each module exposes NAME and build(ctx, lod) -> [(node, MeshData in FIA mm)].

Order matters only for ctx.cache sharing (cockpit before rear_body); every builder can also run alone.
`marks` is a post-pass on the merged body (marks.apply), `shadow_proxy` builds the cast-only proxy.
"""
from . import (cockpit, controls, diffuser, engine_cover_airbox, exhaust, fin, floor, front_wing, halo, inlet_cowl, marks,
               mirrors, nose_chassis, rear_body, rear_wing, shadow_proxy, suspension, tail_lights, uprights, wheels)

BUILDERS = [nose_chassis, cockpit, controls, halo, mirrors, rear_body, inlet_cowl, engine_cover_airbox, fin, floor, diffuser,
            front_wing, rear_wing, tail_lights, exhaust, wheels, uprights, suspension]

__all__ = ["BUILDERS", "marks", "shadow_proxy"]
