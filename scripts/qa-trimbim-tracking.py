"""Compare a native TRB export with a same-model IFC and optional SketchUp TRB import.

Run with uv run --with ifcopenshell python scripts/qa-trimbim-tracking.py MODEL.trb MODEL.ifc [import-tracking.json].
The fixture must contain two occurrences of one definition and a separate definition.
"""
import argparse
import hashlib
import json
import struct
from pathlib import Path

import ifcopenshell


def ifc_tracking_entities(path):
    rows = []
    model = ifcopenshell.open(str(path))
    for element in model.by_type("IfcElement"):
        sets = [r.RelatingPropertyDefinition for r in element.IsDefinedBy
                if r.is_a("IfcRelDefinesByProperties") and r.RelatingPropertyDefinition.is_a("IfcPropertySet")
                and r.RelatingPropertyDefinition.Name == "SU_Interoperability"]
        if not sets:
            continue
        assert len(sets) == 1, f"Duplicate property sets on {element.GlobalId}"
        fields = {p.Name: p.NominalValue.wrappedValue for p in sets[0].HasProperties if p.is_a("IfcPropertySingleValue") and p.NominalValue}
        assert fields["GUIDInstance"] == element.GlobalId
        rows.append({key: fields[key] for key in ("ComponentInstance", "GUIDInstance", "GUIDDefinition")})
    assert len({r["GUIDInstance"] for r in rows}) == len(rows)
    assert 1 < len({r["GUIDDefinition"] for r in rows}) < len(rows), "The model must exercise shared and distinct definitions."
    return rows


def check(trb, ifc, imported):
    data = trb.read_bytes()
    assert data[4:8] == b"TRB8"
    rows = ifc_tracking_entities(ifc)
    tokens = {"SU_Interoperability", "ComponentInstance", "ComponentDefinition", "GUIDInstance", "GUIDDefinition"}
    tokens.update(str(value) for row in rows for value in row.values() if value)
    for token in tokens:
        text = token.encode("utf-8")
        assert struct.pack("<I", len(text)) + text + bytes(1) in data, f"Missing TRB string entry: {token}"
    results = {"trb_sha256": hashlib.sha256(data).hexdigest(), "ifc_sha256": hashlib.sha256(ifc.read_bytes()).hexdigest(),
               "paired_ifc_entities": rows, "matching_trb_dictionary_entries": sorted(tokens),
               "trb_object_property_binding_verified": False}
    if imported:
        source = json.loads(imported.read_text())
        assert source["input_sha256"] == results["trb_sha256"] and source["host_version"].startswith("27.")
        # The SketchUp TRB importer stores IFC names and IDs under the same
        # occurrence and definition. Keep occurrences distinct even for copies
        # that have identical instance names.
        dictionaries = json.loads(imported.with_name("tracking-dictionaries.json").read_text())
        entities = {}
        for d in dictionaries:
            occurrence = tuple(d["occurrence"])
            if d["owner"] != "ComponentDefinition" or d["path"] not in (["IFC 4", "GlobalId"], ["IFC 4", "Name"]):
                continue
            record = entities.setdefault(occurrence, {})
            record[d["path"][1]] = d["fields"]["value"]
        matched = []
        for row in rows:
            hits = [path for path, fields in entities.items()
                    if fields.get("GlobalId") == row["GUIDInstance"] and fields.get("Name") == row["ComponentInstance"]]
            assert len(hits) == 1, f"Expected one imported TRB occurrence for {row}, got {hits}"
            matched.append({"occurrence": hits[0], "name": row["ComponentInstance"], "instance_guid": row["GUIDInstance"]})
        assert len({tuple(m["occurrence"]) for m in matched}) == len(matched)
        matches_full = all(any(all(b["fields"].get(k) == v for k, v in row.items()) for b in source["bindings"])
                           for row in rows)
        results.update(trb_object_property_binding_verified=matches_full, trb_import_host=source["host_version"],
                       imported_name_and_instance_guid=matched, complete_native_tracking_dictionary_count=len(source["bindings"]))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trb", type=Path)
    parser.add_argument("ifc", type=Path)
    parser.add_argument("imported", type=Path, nargs="?")
    args = parser.parse_args()
    print(json.dumps(check(args.trb, args.ifc, args.imported), ensure_ascii=False, indent=2))
