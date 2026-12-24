"""Deterministic fictional delivery drill. Coordinates are for simulation only."""

from random import Random


def district(seed: int = 2018) -> dict:
    rng = Random(seed)
    locations = [
        {"id": ident, "kind": kind, "name": name, "lon": lon, "lat": lat}
        for ident, kind, name, lon, lat in [
            ("depot", "depot", "West store", 76.372, 9.43),
            ("fork", "junction", "Canal fork", 76.39, 9.43),
            ("beyond", "junction", "East ramp", 76.41, 9.43),
            ("shelter-1", "shelter", "East hall", 76.45, 9.43),
            ("shelter-2", "shelter", "North hall", 76.42, 9.479),
            ("hospital", "hospital", "North clinic", 76.4, 9.46),
            ("village-1", "village", "South island", 76.39, 9.4),
            ("village-2", "village", "Lake island", 76.41, 9.4),
        ]
    ]
    edges = [
        {
            "id": ident,
            "source": source,
            "target": target,
            "minutes": minutes,
            "length_m": length,
            "bridge": ident == "outbound",
            "boundary": ident == "rim",
            "verified": True,
            "restrictions": ["one-way"],
        }
        for ident, source, target, minutes, length in [
            ("approach", "depot", "fork", 4, 2000),
            ("outbound", "fork", "beyond", 5, 2300),
            ("short", "beyond", "shelter-1", 9, 4500),
            ("detour", "fork", "shelter-1", 30, 10300),
            ("clinic", "fork", "hospital", 10, 3700),
            ("service", "fork", "hospital", 14, 4300),
            ("rim", "hospital", "shelter-2", 12, 3300),
            ("island", "village-1", "village-2", 6, 2300),
        ]
    ]
    return {
        "simulated": True,
        "seed": seed,
        "clock": "2018-08-21T08:00:00Z",
        "locations": locations,
        "edges": edges,
        "inventory": {"water_kits": 120},
        "vehicles": [
            {"id": "truck-1", "capacity": 100, "location": "depot"},
            {"id": "truck-2", "capacity": 60, "location": "depot"},
        ],
        "requests": [
            {
                "id": f"request-{number}",
                "destination": destination,
                "kits": kits,
                "priority": priority,
            }
            for number, (destination, kits, priority) in enumerate(
                [
                    ("shelter-1", 80, 1),
                    ("hospital", rng.randint(35, 45), 2),
                    ("shelter-2", rng.randint(20, 30), 3),
                ],
                start=1,
            )
        ],
    }
