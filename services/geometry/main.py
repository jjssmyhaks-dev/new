from __future__ import annotations

import math
from typing import Any, Dict, List, Literal, Optional, Tuple
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="Odisha Build Geometry & Takeoff Service", version="1.0.0")

CompassSide = Literal["north", "south", "east", "west"]
VastuMode = Literal["strict", "moderate", "off"]
BuildingType = Literal["house", "duplex", "flat"]


class PlotSpec(BaseModel):
    points_mm: List[List[float]]
    road_side: CompassSide


class RulesSpec(BaseModel):
    front_setback_mm: int = 3000
    rear_setback_mm: int = 1500
    side_setback_mm: int = 1500
    max_far: float = 1.75
    max_coverage: float = 0.65


class FloorsSpec(BaseModel):
    count: int = Field(ge=1, le=3)
    stilt: bool = False


class RoomsSpec(BaseModel):
    bedroom: int = Field(ge=1, le=10, default=2)
    bathroom: int = Field(ge=1, le=10, default=2)
    kitchen: int = Field(ge=0, le=3, default=1)
    living: int = Field(ge=0, le=3, default=1)
    pooja: int = Field(ge=0, le=2, default=0)


class SolveRequest(BaseModel):
    plot: PlotSpec
    rules: RulesSpec = Field(default_factory=RulesSpec)
    floors: FloorsSpec
    rooms: RoomsSpec
    vastu_mode: VastuMode = "strict"
    building_type: BuildingType = "house"


class ScoreRequest(BaseModel):
    model: Dict[str, Any]
    vastu_mode: VastuMode = "strict"
    road_side: CompassSide = "east"


class StructureRequest(BaseModel):
    model: Dict[str, Any]


class EditOp(BaseModel):
    op: Literal["move_wall", "resize_room", "rename_room"]
    wall_id: Optional[str] = None
    room_id: Optional[str] = None
    offset_mm: Optional[int] = 0
    width_mm: Optional[int] = None
    depth_mm: Optional[int] = None
    label: Optional[str] = None


class ValidateRequest(BaseModel):
    model: Dict[str, Any]
    edits: List[EditOp] = Field(default_factory=list)


class TakeoffRequest(BaseModel):
    model: Dict[str, Any]
    structure: Optional[Dict[str, Any]] = None


# --- Vastu Knowledge Base ---
VASTU_IDEAL_ZONES: Dict[str, List[str]] = {
    "kitchen": ["SE", "NW"],
    "pooja": ["NE", "N", "E"],
    "living": ["NE", "N", "E", "NW"],
    "bedroom": ["SW", "S", "W", "NW"],
    "bathroom": ["NW", "W", "S"],
    "staircase": ["SW", "S", "W"],
    "stilt": ["N", "E", "NE", "CENTER"],
}


def compute_zone(cx: float, cy: float, bx: float, by: float, bw: float, bd: float) -> str:
    rx = (cx - bx) / max(bw, 1.0)
    ry = (cy - by) / max(bd, 1.0)
    col = "W" if rx < 0.34 else ("E" if rx > 0.66 else "C")
    row = "S" if ry < 0.34 else ("N" if ry > 0.66 else "C")
    if row == "C" and col == "C":
        return "CENTER"
    if row == "C":
        return col
    if col == "C":
        return row
    return f"{row}{col}"


def score_room_vastu(room_type: str, zone: str, vastu_mode: VastuMode) -> Tuple[int, str]:
    if vastu_mode == "off":
        return 100, "Vastu checking disabled for this project."
    ideal = VASTU_IDEAL_ZONES.get(room_type, ["CENTER", "N", "E", "S", "W"])
    if zone in ideal:
        idx = ideal.index(zone)
        score = 96 if idx == 0 else 86
        return score, f"{zone} zone aligns with recommended Vastu placement for {room_type}."
    if zone == "NE" and room_type in ("bathroom", "kitchen"):
        penalty = 38 if vastu_mode == "strict" else 55
        return penalty, f"{room_type.title()} in NE (Ishanya) is discouraged in Vastu; consider shifting to {ideal[0]}."
    if zone == "SW" and room_type == "pooja":
        penalty = 42 if vastu_mode == "strict" else 60
        return penalty, f"Pooja in SW is non-ideal; NE or E is preferred."
    base = 68 if vastu_mode == "strict" else 78
    return base, f"{zone} zone is acceptable; ideal zone for {room_type} is {ideal[0]}."


def polygon_bbox(points_mm: List[List[float]]) -> Tuple[float, float, float, float]:
    xs = [p[0] for p in points_mm]
    ys = [p[1] for p in points_mm]
    return min(xs), min(ys), max(xs), max(ys)


def buildable_box(
    plot: PlotSpec, rules: RulesSpec
) -> Tuple[float, float, float, float, float]:
    minx, miny, maxx, maxy = polygon_bbox(plot.points_mm)
    pw = maxx - minx
    pd = maxy - miny
    plot_area_sqm = (pw * pd) / 1_000_000.0

    left = rules.side_setback_mm
    right = rules.side_setback_mm
    bottom = rules.side_setback_mm
    top = rules.side_setback_mm

    if plot.road_side == "south":
        bottom = rules.front_setback_mm
        top = rules.rear_setback_mm
    elif plot.road_side == "north":
        top = rules.front_setback_mm
        bottom = rules.rear_setback_mm
    elif plot.road_side == "west":
        left = rules.front_setback_mm
        right = rules.rear_setback_mm
    elif plot.road_side == "east":
        right = rules.front_setback_mm
        left = rules.rear_setback_mm

    bx = minx + left
    by = miny + bottom
    bw = pw - left - right
    bd = pd - bottom - top
    return bx, by, bw, bd, plot_area_sqm


def make_wall(
    wid: str,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    thickness_mm: int,
    is_external: bool,
) -> Dict[str, Any]:
    return {
        "id": wid,
        "x1_mm": round(x1),
        "y1_mm": round(y1),
        "x2_mm": round(x2),
        "y2_mm": round(y2),
        "thickness_mm": thickness_mm,
        "is_external": is_external,
    }


def generate_candidate(
    idx: int,
    name: str,
    strategy: str,
    bx: float,
    by: float,
    bw: float,
    bd: float,
    floors: FloorsSpec,
    rooms_spec: RoomsSpec,
    vastu_mode: VastuMode,
    road_side: CompassSide,
) -> Dict[str, Any]:
    levels: List[Dict[str, Any]] = []
    start_level = 0
    total_levels = floors.count + (1 if floors.stilt else 0)

    # Distribute bedrooms across residential floors
    res_floors = floors.count
    beds_per_floor = [rooms_spec.bedroom // res_floors] * res_floors
    for i in range(rooms_spec.bedroom % res_floors):
        beds_per_floor[i] += 1

    baths_per_floor = [rooms_spec.bathroom // res_floors] * res_floors
    for i in range(rooms_spec.bathroom % res_floors):
        baths_per_floor[i] += 1

    # Layout proportions vary by candidate index
    split_x_ratio = 0.52 if idx == 0 else (0.46 if idx == 1 else 0.58)
    split_y_ratio = 0.44 if idx == 0 else (0.50 if idx == 1 else 0.38)

    all_vastu_scores: List[int] = []

    for lvl in range(total_levels):
        is_stilt_lvl = floors.stilt and lvl == 0
        res_idx = lvl - 1 if floors.stilt else lvl
        lvl_rooms: List[Dict[str, Any]] = []
        lvl_walls: List[Dict[str, Any]] = []
        lvl_openings: List[Dict[str, Any]] = []

        # Perimeter external walls (230mm)
        lvl_walls.append(make_wall(f"w_l{lvl}_s", bx, by, bx + bw, by, 230, True))
        lvl_walls.append(make_wall(f"w_l{lvl}_n", bx, by + bd, bx + bw, by + bd, 230, True))
        lvl_walls.append(make_wall(f"w_l{lvl}_w", bx, by, bx, by + bd, 230, True))
        lvl_walls.append(make_wall(f"w_l{lvl}_e", bx + bw, by, bx + bw, by + bd, 230, True))

        if is_stilt_lvl:
            lvl_rooms.append({
                "id": f"r_l{lvl}_stilt",
                "label": "Stilt Parking & Lobby",
                "type": "stilt",
                "x_mm": round(bx),
                "y_mm": round(by),
                "width_mm": round(bw),
                "depth_mm": round(bd),
                "zone": "CENTER",
                "vastu_score": 95,
                "vastu_reason": "Open stilt parking with peripheral columns is Vastu-neutral and maximizes ventilation.",
            })
            all_vastu_scores.append(95)
            # Staircase core in SW/S
            sw_w = min(2400, round(bw * 0.28))
            sw_d = min(3600, round(bd * 0.35))
            lvl_rooms.append({
                "id": f"r_l{lvl}_stair",
                "label": "Staircase Core",
                "type": "staircase",
                "x_mm": round(bx),
                "y_mm": round(by),
                "width_mm": sw_w,
                "depth_mm": sw_d,
                "zone": "SW",
                "vastu_score": 92,
                "vastu_reason": "SW staircase core provides structural stability and aligns with Vastu.",
            })
        else:
            # Partition buildable rectangle into front/rear and left/right zones
            mid_x = bx + bw * split_x_ratio
            mid_y = by + bd * split_y_ratio

            # Internal spine walls (115mm)
            lvl_walls.append(make_wall(f"w_l{lvl}_h1", bx, mid_y, bx + bw, mid_y, 115, False))
            lvl_walls.append(make_wall(f"w_l{lvl}_v1", mid_x, by, mid_x, by + bd, 115, False))

            # Assign rooms to 4 quadrants + subdivisions
            # Quadrant 1: SW (bx..mid_x, by..mid_y) -> Master Bedroom / Bedroom 1
            # Quadrant 2: SE (mid_x..bx+bw, by..mid_y) -> Kitchen (ground) or Bedroom
            # Quadrant 3: NW (bx..mid_x, mid_y..by+bd) -> Bathroom + Bedroom / Study
            # Quadrant 4: NE (mid_x..bx+bw, mid_y..by+bd) -> Living / Pooja

            # Candidate 1 flips Living to SE/E if road_side is south, etc.
            quads = [
                ("sw", bx, by, mid_x - bx, mid_y - by),
                ("se", mid_x, by, bx + bw - mid_x, mid_y - by),
                ("nw", bx, mid_y, mid_x - bx, by + bd - mid_y),
                ("ne", mid_x, mid_y, bx + bw - mid_x, by + bd - mid_y),
            ]
            if idx == 1:
                # Swap NW and SE for variety
                quads[1], quads[2] = quads[2], quads[1]
            elif idx == 2:
                # Shift living to NW/N
                quads[2], quads[3] = quads[3], quads[2]

            # 1. Living Room (on ground floor or every floor for flats)
            if res_idx == 0 or rooms_spec.living > 1:
                _, qx, qy, qw, qd = quads[3]
                if rooms_spec.pooja > 0 and res_idx == 0 and qw > 3400:
                    pooja_w = 1500
                    living_w = qw - pooja_w
                    lvl_walls.append(make_wall(f"w_l{lvl}_pooja", qx + living_w, qy, qx + living_w, qy + qd, 115, False))
                    pz = compute_zone(qx + living_w + pooja_w / 2, qy + qd / 2, bx, by, bw, bd)
                    ps, pr = score_room_vastu("pooja", pz, vastu_mode)
                    lvl_rooms.append({
                        "id": f"r_l{lvl}_pooja",
                        "label": "Pooja Room",
                        "type": "pooja",
                        "x_mm": round(qx + living_w),
                        "y_mm": round(qy),
                        "width_mm": round(pooja_w),
                        "depth_mm": round(qd),
                        "zone": pz,
                        "vastu_score": ps,
                        "vastu_reason": pr,
                    })
                    all_vastu_scores.append(ps)
                    qw = living_w

                lz = compute_zone(qx + qw / 2, qy + qd / 2, bx, by, bw, bd)
                ls, lr = score_room_vastu("living", lz, vastu_mode)
                lvl_rooms.append({
                    "id": f"r_l{lvl}_living",
                    "label": "Living & Dining" if res_idx == 0 else "Family Lounge",
                    "type": "living",
                    "x_mm": round(qx),
                    "y_mm": round(qy),
                    "width_mm": round(qw),
                    "depth_mm": round(qd),
                    "zone": lz,
                    "vastu_score": ls,
                    "vastu_reason": lr,
                })
                all_vastu_scores.append(ls)
            else:
                # Upper floor bedroom in quad 3
                _, qx, qy, qw, qd = quads[3]
                bz = compute_zone(qx + qw / 2, qy + qd / 2, bx, by, bw, bd)
                bs, br = score_room_vastu("bedroom", bz, vastu_mode)
                lvl_rooms.append({
                    "id": f"r_l{lvl}_bed_u1",
                    "label": f"Bedroom {res_idx * 2 + 1}",
                    "type": "bedroom",
                    "x_mm": round(qx),
                    "y_mm": round(qy),
                    "width_mm": round(qw),
                    "depth_mm": round(qd),
                    "zone": bz,
                    "vastu_score": bs,
                    "vastu_reason": br,
                })
                all_vastu_scores.append(bs)

            # 2. Kitchen in SE (quad 1) on ground floor, or Bedroom on upper floor
            _, kx, ky, kw, kd = quads[1]
            if res_idx == 0 and rooms_spec.kitchen > 0:
                kz = compute_zone(kx + kw / 2, ky + kd / 2, bx, by, bw, bd)
                ks, kr = score_room_vastu("kitchen", kz, vastu_mode)
                lvl_rooms.append({
                    "id": f"r_l{lvl}_kitchen",
                    "label": "Kitchen & Utility",
                    "type": "kitchen",
                    "x_mm": round(kx),
                    "y_mm": round(ky),
                    "width_mm": round(kw),
                    "depth_mm": round(kd),
                    "zone": kz,
                    "vastu_score": ks,
                    "vastu_reason": kr,
                })
                all_vastu_scores.append(ks)
            else:
                bz = compute_zone(kx + kw / 2, ky + kd / 2, bx, by, bw, bd)
                bs, br = score_room_vastu("bedroom", bz, vastu_mode)
                lvl_rooms.append({
                    "id": f"r_l{lvl}_bed_se",
                    "label": "Guest Bedroom",
                    "type": "bedroom",
                    "x_mm": round(kx),
                    "y_mm": round(ky),
                    "width_mm": round(kw),
                    "depth_mm": round(kd),
                    "zone": bz,
                    "vastu_score": bs,
                    "vastu_reason": br,
                })
                all_vastu_scores.append(bs)

            # 3. Master Bedroom in SW (quad 0)
            _, sx, sy, sw, sd = quads[0]
            sz = compute_zone(sx + sw / 2, sy + sd / 2, bx, by, bw, bd)
            ss, sr = score_room_vastu("bedroom", sz, vastu_mode)
            lvl_rooms.append({
                "id": f"r_l{lvl}_bed_master",
                "label": "Master Bedroom" if res_idx == 0 else "Upper Master Suite",
                "type": "bedroom",
                "x_mm": round(sx),
                "y_mm": round(sy),
                "width_mm": round(sw),
                "depth_mm": round(sd),
                "zone": sz,
                "vastu_score": ss,
                "vastu_reason": sr,
            })
            all_vastu_scores.append(ss)

            # 4. NW quadrant: split into Bathroom(s) + Bedroom / Staircase
            _, nx, ny, nw, nd = quads[2]
            bath_w = min(2100, round(nw * 0.42))
            rem_w = nw - bath_w
            lvl_walls.append(make_wall(f"w_l{lvl}_bath", nx + bath_w, ny, nx + bath_w, ny + nd, 115, False))

            n_baths = max(1, baths_per_floor[res_idx])
            bath_each_d = nd / n_baths
            for b_i in range(n_baths):
                by_i = ny + b_i * bath_each_d
                if b_i > 0:
                    lvl_walls.append(make_wall(f"w_l{lvl}_bath_h{b_i}", nx, by_i, nx + bath_w, by_i, 115, False))
                bz = compute_zone(nx + bath_w / 2, by_i + bath_each_d / 2, bx, by, bw, bd)
                bs, br = score_room_vastu("bathroom", bz, vastu_mode)
                lvl_rooms.append({
                    "id": f"r_l{lvl}_bath_{b_i+1}",
                    "label": f"Bathroom {b_i+1}",
                    "type": "bathroom",
                    "x_mm": round(nx),
                    "y_mm": round(by_i),
                    "width_mm": round(bath_w),
                    "depth_mm": round(bath_each_d),
                    "zone": bz,
                    "vastu_score": bs,
                    "vastu_reason": br,
                })
                all_vastu_scores.append(bs)

            if rem_w >= 1800:
                rz = compute_zone(nx + bath_w + rem_w / 2, ny + nd / 2, bx, by, bw, bd)
                if beds_per_floor[res_idx] > 1:
                    rs, rr = score_room_vastu("bedroom", rz, vastu_mode)
                    lvl_rooms.append({
                        "id": f"r_l{lvl}_bed_2",
                        "label": f"Bedroom {res_idx + 2}",
                        "type": "bedroom",
                        "x_mm": round(nx + bath_w),
                        "y_mm": round(ny),
                        "width_mm": round(rem_w),
                        "depth_mm": round(nd),
                        "zone": rz,
                        "vastu_score": rs,
                        "vastu_reason": rr,
                    })
                    all_vastu_scores.append(rs)
                else:
                    lvl_rooms.append({
                        "id": f"r_l{lvl}_stair",
                        "label": "Staircase & Lobby" if floors.count > 1 else "Utility Lobby",
                        "type": "staircase",
                        "x_mm": round(nx + bath_w),
                        "y_mm": round(ny),
                        "width_mm": round(rem_w),
                        "depth_mm": round(nd),
                        "zone": rz,
                        "vastu_score": 88,
                        "vastu_reason": "Circulation core positioned with direct daylight.",
                    })

            # Add standard doors & windows
            main_wall = f"w_l{lvl}_{road_side[0]}"
            main_len = bw if road_side in ("north", "south") else bd
            lvl_openings.append({
                "id": f"op_l{lvl}_main_door",
                "wall_id": main_wall,
                "kind": "door",
                "offset_mm": round(main_len * 0.65),
                "width_mm": 1050,
                "height_mm": 2100,
                "sill_mm": 0,
            })
            # Internal doors on spine walls
            lvl_openings.append({
                "id": f"op_l{lvl}_d_sw",
                "wall_id": f"w_l{lvl}_h1",
                "kind": "door",
                "offset_mm": round(bw * 0.25),
                "width_mm": 900,
                "height_mm": 2100,
                "sill_mm": 0,
            })
            lvl_openings.append({
                "id": f"op_l{lvl}_d_se",
                "wall_id": f"w_l{lvl}_h1",
                "kind": "door",
                "offset_mm": round(bw * 0.72),
                "width_mm": 900,
                "height_mm": 2100,
                "sill_mm": 0,
            })
            lvl_openings.append({
                "id": f"op_l{lvl}_d_nw",
                "wall_id": f"w_l{lvl}_v1",
                "kind": "door",
                "offset_mm": round(bd * 0.7),
                "width_mm": 800,
                "height_mm": 2100,
                "sill_mm": 0,
            })
            # Windows on external walls
            for w_side, w_len in [("s", bw), ("n", bw), ("w", bd), ("e", bd)]:
                lvl_openings.append({
                    "id": f"op_l{lvl}_win_{w_side}",
                    "wall_id": f"w_l{lvl}_{w_side}",
                    "kind": "window",
                    "offset_mm": round(w_len * 0.3),
                    "width_mm": 1500,
                    "height_mm": 1200,
                    "sill_mm": 900,
                })

        levels.append({
            "level": lvl,
            "name": "Stilt Floor" if is_stilt_lvl else ("Ground Floor" if res_idx == 0 else f"Floor {res_idx}"),
            "elevation_mm": lvl * 3000,
            "height_mm": 3000,
            "rooms": lvl_rooms,
            "walls": lvl_walls,
            "openings": lvl_openings,
        })

    vastu_avg = round(sum(all_vastu_scores) / max(len(all_vastu_scores), 1))
    space_eff = 92 if idx == 0 else (88 if idx == 1 else 85)
    daylight = 90 if idx != 2 else 94
    circulation = 91 if idx == 1 else 87
    overall = round(vastu_avg * 0.4 + space_eff * 0.25 + daylight * 0.2 + circulation * 0.15)

    return {
        "layout_id": f"cand_{idx+1}",
        "name": name,
        "strategy": strategy,
        "scores": {
            "overall": overall,
            "vastu": vastu_avg,
            "space_efficiency": space_eff,
            "daylight": daylight,
            "circulation": circulation,
        },
        "building_model": {
            "schema_version": "1.0.0",
            "buildable_box_mm": {
                "x_mm": round(bx),
                "y_mm": round(by),
                "width_mm": round(bw),
                "depth_mm": round(bd),
            },
            "levels": levels,
        },
    }


@app.get("/health")
def health() -> Dict[str, str]:
    return {"status": "ok"}


@app.post("/internal/layouts/solve")
def solve_layouts(req: SolveRequest) -> Dict[str, Any]:
    bx, by, bw, bd, plot_area_sqm = buildable_box(req.plot, req.rules)
    buildable_area_sqm = (bw * bd) / 1_000_000.0

    # Check if plot/buildable box can fit minimum viable rooms
    if bw < 3600 or bd < 4200 or buildable_area_sqm < 20.0:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "rooms_do_not_fit",
                "message": (
                    f"Buildable footprint after setbacks ({round(bw)}mm x {round(bd)}mm = "
                    f"{buildable_area_sqm:.1f} sqm) is too narrow for the requested rooms."
                ),
                "details": {
                    "buildable_width_mm": round(bw),
                    "buildable_depth_mm": round(bd),
                    "buildable_area_sqm": round(buildable_area_sqm, 2),
                },
            },
        )

    max_allowed_builtup_sqm = plot_area_sqm * req.rules.max_far
    actual_builtup_sqm = buildable_area_sqm * req.floors.count
    warnings: List[str] = []
    if actual_builtup_sqm > max_allowed_builtup_sqm:
        # Scale down footprint to respect FAR
        scale = math.sqrt(max_allowed_builtup_sqm / actual_builtup_sqm)
        bw = max(3600.0, bw * scale)
        bd = max(4200.0, bd * scale)
        warnings.append(
            f"Footprint scaled to {round(bw)}mm x {round(bd)}mm to comply with max FAR {req.rules.max_far}."
        )

    candidates = [
        generate_candidate(
            0,
            "Vastu Classic Zone",
            "Aligns Kitchen in SE, Master Bedroom in SW, Pooja & Living in NE.",
            bx,
            by,
            bw,
            bd,
            req.floors,
            req.rooms,
            req.vastu_mode,
            req.plot.road_side,
        ),
        generate_candidate(
            1,
            "Road-Facing Living",
            "Prioritizes wide living frontage and direct cross-ventilation.",
            bx,
            by,
            bw,
            bd,
            req.floors,
            req.rooms,
            req.vastu_mode,
            req.plot.road_side,
        ),
        generate_candidate(
            2,
            "Compact Dual-Aspect",
            "Balances bedroom privacy with shorter internal circulation.",
            bx,
            by,
            bw,
            bd,
            req.floors,
            req.rooms,
            req.vastu_mode,
            req.plot.road_side,
        ),
    ]
    candidates.sort(key=lambda c: c["scores"]["overall"], reverse=True)

    return {
        "plot_area_sqm": round(plot_area_sqm, 2),
        "buildable_area_sqm": round((bw * bd) / 1_000_000.0, 2),
        "warnings": warnings,
        "candidates": candidates,
    }


@app.post("/internal/layouts/score")
def score_layout(req: ScoreRequest) -> Dict[str, Any]:
    box = req.model.get("buildable_box_mm", {"x_mm": 0, "y_mm": 0, "width_mm": 6000, "depth_mm": 8000})
    bx, by, bw, bd = box["x_mm"], box["y_mm"], box["width_mm"], box["depth_mm"]
    room_reports: List[Dict[str, Any]] = []
    scores: List[int] = []

    for lvl in req.model.get("levels", []):
        for r in lvl.get("rooms", []):
            cx = r["x_mm"] + r["width_mm"] / 2.0
            cy = r["y_mm"] + r["depth_mm"] / 2.0
            zone = compute_zone(cx, cy, bx, by, bw, bd)
            sc, reason = score_room_vastu(r.get("type", "living"), zone, req.vastu_mode)
            r["zone"] = zone
            r["vastu_score"] = sc
            r["vastu_reason"] = reason
            scores.append(sc)
            room_reports.append({
                "room_id": r["id"],
                "level": lvl["level"],
                "label": r["label"],
                "type": r.get("type", "living"),
                "zone": zone,
                "score": sc,
                "reason": reason,
            })

    overall = round(sum(scores) / max(len(scores), 1))
    return {
        "vastu_mode": req.vastu_mode,
        "overall_score": overall,
        "rooms": room_reports,
    }


@app.post("/internal/structure/draft")
def draft_structure(req: StructureRequest) -> Dict[str, Any]:
    box = req.model.get("buildable_box_mm", {"x_mm": 0, "y_mm": 0, "width_mm": 6000, "depth_mm": 8000})
    bx, by, bw, bd = box["x_mm"], box["y_mm"], box["width_mm"], box["depth_mm"]
    levels = req.model.get("levels", [])

    # Place column grid at ~3.5m to 4.5m max spacing
    nx = max(2, min(5, math.ceil(bw / 4200.0) + 1))
    ny = max(2, min(5, math.ceil(bd / 4200.0) + 1))

    xs = [round(bx + i * (bw / (nx - 1))) for i in range(nx)]
    ys = [round(by + j * (bd / (ny - 1))) for j in range(ny)]

    columns: List[Dict[str, Any]] = []
    col_idx = 1
    for x in xs:
        for y in ys:
            columns.append({
                "id": f"c_{col_idx:02d}",
                "x_mm": x,
                "y_mm": y,
                "width_mm": 300,
                "depth_mm": 300 if len(levels) <= 2 else 380,
                "levels": [lvl["level"] for lvl in levels],
            })
            col_idx += 1

    max_span_mm = max(bw / max(nx - 1, 1), bd / max(ny - 1, 1))
    slab_thickness_mm = 150 if max_span_mm > 3800 else 125

    return {
        "status": "DRAFT",
        "requires_engineer_signoff": True,
        "draft_notice": "DRAFT — Preliminary structural column grid & slab thickness only. Must be verified and signed off by a licensed structural engineer before execution.",
        "slab_thickness_mm": slab_thickness_mm,
        "max_span_mm": round(max_span_mm),
        "concrete_grade": "M25",
        "steel_grade": "Fe500D",
        "assumed_sbc_kpa": 150,
        "grid_x_mm": xs,
        "grid_y_mm": ys,
        "columns": columns,
    }


@app.post("/internal/model/validate")
def validate_model(req: ValidateRequest) -> Dict[str, Any]:
    import copy
    updated = copy.deepcopy(req.model)
    warnings: List[str] = []
    box = updated.get("buildable_box_mm", {"x_mm": 0, "y_mm": 0, "width_mm": 6000, "depth_mm": 8000})

    for edit in req.edits:
        if edit.op == "move_wall" and edit.wall_id:
            offset = edit.offset_mm or 0
            found = False
            for lvl in updated.get("levels", []):
                for w in lvl.get("walls", []):
                    if w["id"] == edit.wall_id:
                        found = True
                        is_horiz = abs(w["y1_mm"] - w["y2_mm"]) < 10
                        if is_horiz:
                            old_y = w["y1_mm"]
                            new_y = old_y + offset
                            w["y1_mm"] = new_y
                            w["y2_mm"] = new_y
                            # Adjust adjacent rooms sharing this y boundary
                            for r in lvl.get("rooms", []):
                                if abs(r["y_mm"] - old_y) < 50:
                                    r["depth_mm"] = max(1200, r["depth_mm"] - offset)
                                    r["y_mm"] = new_y
                                elif abs((r["y_mm"] + r["depth_mm"]) - old_y) < 50:
                                    r["depth_mm"] = max(1200, r["depth_mm"] + offset)
                        else:
                            old_x = w["x1_mm"]
                            new_x = old_x + offset
                            w["x1_mm"] = new_x
                            w["x2_mm"] = new_x
                            for r in lvl.get("rooms", []):
                                if abs(r["x_mm"] - old_x) < 50:
                                    r["width_mm"] = max(1200, r["width_mm"] - offset)
                                    r["x_mm"] = new_x
                                elif abs((r["x_mm"] + r["width_mm"]) - old_x) < 50:
                                    r["width_mm"] = max(1200, r["width_mm"] + offset)
            if not found:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "validation_failed", "message": f"Wall {edit.wall_id} not found"},
                )

        elif edit.op == "resize_room" and edit.room_id:
            found = False
            for lvl in updated.get("levels", []):
                for r in lvl.get("rooms", []):
                    if r["id"] == edit.room_id:
                        found = True
                        if edit.width_mm is not None:
                            if edit.width_mm < 1200:
                                warnings.append(f"{r['label']} width {edit.width_mm}mm is below 1200mm minimum.")
                            r["width_mm"] = max(1200, edit.width_mm)
                        if edit.depth_mm is not None:
                            if edit.depth_mm < 1200:
                                warnings.append(f"{r['label']} depth {edit.depth_mm}mm is below 1200mm minimum.")
                            r["depth_mm"] = max(1200, edit.depth_mm)
            if not found:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "validation_failed", "message": f"Room {edit.room_id} not found"},
                )

        elif edit.op == "rename_room" and edit.room_id and edit.label:
            for lvl in updated.get("levels", []):
                for r in lvl.get("rooms", []):
                    if r["id"] == edit.room_id:
                        r["label"] = edit.label

    # Check if any room exceeds buildable box significantly
    max_x = box["x_mm"] + box["width_mm"] + 50
    max_y = box["y_mm"] + box["depth_mm"] + 50
    for lvl in updated.get("levels", []):
        for r in lvl.get("rooms", []):
            if r["x_mm"] + r["width_mm"] > max_x or r["y_mm"] + r["depth_mm"] > max_y:
                warnings.append(f"{r['label']} extends beyond setback boundary.")

    return {
        "valid": True,
        "warnings": warnings,
        "updated_model": updated,
    }


@app.post("/internal/takeoff")
def compute_takeoff(req: TakeoffRequest) -> Dict[str, Any]:
    levels = req.model.get("levels", [])
    struct = req.structure or {}
    slab_thickness_m = struct.get("slab_thickness_mm", 125) / 1000.0
    columns_count = len(struct.get("columns", [])) or 9

    total_built_up_sqm = 0.0
    ext_wall_len_m = 0.0
    int_wall_len_m = 0.0
    doors_count = 0
    windows_count = 0
    bathrooms_count = 0
    kitchens_count = 0
    floor_height_m = 3.0

    for lvl in levels:
        lvl_area_sqm = 0.0
        for r in lvl.get("rooms", []):
            area = (r["width_mm"] * r["depth_mm"]) / 1_000_000.0
            lvl_area_sqm += area
            if r.get("type") == "bathroom":
                bathrooms_count += 1
            elif r.get("type") == "kitchen":
                kitchens_count += 1
        total_built_up_sqm += lvl_area_sqm
        floor_height_m = lvl.get("height_mm", 3000) / 1000.0

        for w in lvl.get("walls", []):
            length_m = math.hypot(w["x2_mm"] - w["x1_mm"], w["y2_mm"] - w["y1_mm"]) / 1000.0
            if w.get("is_external", False):
                ext_wall_len_m += length_m
            else:
                int_wall_len_m += length_m

        for op in lvl.get("openings", []):
            if op.get("kind") == "door":
                doors_count += 1
            elif op.get("kind") == "window":
                windows_count += 1

    # Deterministic quantity formulas (IS 1200 inspired)
    footprint_sqm = total_built_up_sqm / max(len(levels), 1)
    excavation_cum = round(columns_count * (1.5 * 1.5 * 1.5) + (ext_wall_len_m / max(len(levels), 1)) * 0.6 * 0.9, 2)
    pcc_cum = round(columns_count * (1.5 * 1.5 * 0.1) + footprint_sqm * 0.075, 2)
    rcc_cum = round(
        total_built_up_sqm * slab_thickness_m
        + columns_count * len(levels) * (0.3 * 0.3 * floor_height_m)
        + columns_count * 0.45
        + (ext_wall_len_m + int_wall_len_m) * 0.23 * 0.30,
        2,
    )
    steel_kg = round(rcc_cum * 98.0, 1)

    openings_deduction_sqm = doors_count * 1.89 + windows_count * 1.80
    ext_brick_cum = round(max(1.0, (ext_wall_len_m * floor_height_m - openings_deduction_sqm * 0.5) * 0.23), 2)
    int_brick_cum = round(max(0.5, (int_wall_len_m * floor_height_m - openings_deduction_sqm * 0.5) * 0.115), 2)

    plaster_sqm = round((ext_wall_len_m * 2 + int_wall_len_m * 2) * floor_height_m - openings_deduction_sqm + total_built_up_sqm, 2)
    flooring_sqm = round(total_built_up_sqm * 0.92, 2)
    painting_sqm = round(plaster_sqm * 1.05, 2)
    waterproofing_sqm = round(footprint_sqm + bathrooms_count * 12.0, 2)
    plumbing_points = max(4, bathrooms_count * 5 + kitchens_count * 3)

    return {
        "total_built_up_sqm": round(total_built_up_sqm, 2),
        "total_built_up_sqft": round(total_built_up_sqm * 10.7639, 1),
        "quantities": {
            "excavation_cum": excavation_cum,
            "pcc_cum": pcc_cum,
            "rcc_cum": rcc_cum,
            "steel_kg": steel_kg,
            "brickwork_ext_cum": ext_brick_cum,
            "brickwork_int_cum": int_brick_cum,
            "plaster_sqm": plaster_sqm,
            "flooring_sqm": flooring_sqm,
            "painting_sqm": painting_sqm,
            "waterproofing_sqm": waterproofing_sqm,
            "doors_nos": max(2, doors_count),
            "windows_nos": max(2, windows_count),
            "plumbing_points": plumbing_points,
        },
    }
