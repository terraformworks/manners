"""Read Blender snapshot objects without discarding duplicate strips or fields."""
import json


def _unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate key in Blender snapshot")
        result[key] = value
    return result


def parse_snapshot(data):
    return json.loads(data, object_pairs_hook=_unique_fields)


def read_snapshot(path):
    return parse_snapshot(path.read_text(encoding='utf-8'))
