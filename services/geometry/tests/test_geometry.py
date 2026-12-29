from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def test_solve_layouts_success():
    resp = client.post(
        "/internal/layouts/solve",
        json={
            "plot": {
                "points_mm": [[0, 0], [9000, 0], [9000, 12000], [0, 12000]],
                "road_side": "east",
            },
            "rules": {
                "front_setback_mm": 2500,
                "rear_setback_mm": 1500,
                "side_setback_mm": 1200,
                "max_far": 1.75,
                "max_coverage": 0.65,
            },
            "floors": {"count": 2, "stilt": False},
            "rooms": {"bedroom": 3, "bathroom": 3, "kitchen": 1, "living": 1, "pooja": 1},
            "vastu_mode": "strict",
            "building_type": "house",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["candidates"]) == 3
    top = data["candidates"][0]
    assert top["scores"]["overall"] > 0
    assert len(top["building_model"]["levels"]) == 2


def test_solve_layouts_rooms_do_not_fit():
    resp = client.post(
        "/internal/layouts/solve",
        json={
            "plot": {
                "points_mm": [[0, 0], [4000, 0], [4000, 5000], [0, 5000]],
                "road_side": "north",
            },
            "rules": {
                "front_setback_mm": 3000,
                "rear_setback_mm": 1500,
                "side_setback_mm": 1500,
                "max_far": 1.5,
                "max_coverage": 0.65,
            },
            "floors": {"count": 1, "stilt": False},
            "rooms": {"bedroom": 2, "bathroom": 2, "kitchen": 1, "living": 1, "pooja": 0},
            "vastu_mode": "strict",
            "building_type": "house",
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "rooms_do_not_fit"


def test_structure_draft_and_takeoff():
    solve = client.post(
        "/internal/layouts/solve",
        json={
            "plot": {"points_mm": [[0, 0], [10000, 0], [10000, 12000], [0, 12000]], "road_side": "south"},
            "floors": {"count": 1, "stilt": False},
            "rooms": {"bedroom": 2, "bathroom": 2, "kitchen": 1, "living": 1, "pooja": 1},
            "vastu_mode": "strict",
            "building_type": "house",
        },
    ).json()
    model = solve["candidates"][0]["building_model"]

    struct = client.post("/internal/structure/draft", json={"model": model})
    assert struct.status_code == 200
    sdata = struct.json()
    assert sdata["status"] == "DRAFT"
    assert sdata["requires_engineer_signoff"] is True
    assert len(sdata["columns"]) >= 4

    takeoff = client.post("/internal/takeoff", json={"model": model, "structure": sdata})
    assert takeoff.status_code == 200
    tdata = takeoff.json()
    assert tdata["total_built_up_sqft"] > 0
    assert tdata["quantities"]["rcc_cum"] > 0
    assert tdata["quantities"]["steel_kg"] > 0


def test_model_validate_move_wall():
    solve = client.post(
        "/internal/layouts/solve",
        json={
            "plot": {"points_mm": [[0, 0], [10000, 0], [10000, 12000], [0, 12000]], "road_side": "east"},
            "floors": {"count": 1, "stilt": False},
            "rooms": {"bedroom": 2, "bathroom": 2, "kitchen": 1, "living": 1, "pooja": 0},
            "vastu_mode": "moderate",
            "building_type": "house",
        },
    ).json()
    model = solve["candidates"][0]["building_model"]
    val = client.post(
        "/internal/model/validate",
        json={
            "model": model,
            "edits": [{"op": "move_wall", "wall_id": "w_l0_h1", "offset_mm": 300}],
        },
    )
    assert val.status_code == 200
    assert val.json()["valid"] is True
