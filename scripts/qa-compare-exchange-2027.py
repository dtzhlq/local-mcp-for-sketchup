"""Compare the output of NativeExchangeQA after a dedicated SketchUp host exits.

Use uv run --with ezdxf --with pillow --with usd-core python scripts/qa-compare-exchange-2027.py DIRECTORY.
"""
import argparse
from collections import Counter
import hashlib
import json
import subprocess
from pathlib import Path


def dxf_counts(path):
    import ezdxf

    entities = Counter()
    drawing = ezdxf.readfile(path)
    for block in drawing.blocks:
        for entity in block:
            kind = entity.dxftype()
            if kind == "POLYLINE" and entity.is_poly_face_mesh:
                kind = "POLYFACE"
            entities[kind] += 1
    return entities


def dwg_counts(path, reader):
    raw = subprocess.run([reader, "-O", "JSON", path], check=True, capture_output=True)
    entities = Counter(row["entity"] for row in json.loads(raw.stdout)["OBJECTS"] if "entity" in row)
    entities["POLYFACE"] = entities.pop("POLYLINE_PFACE", 0)
    return entities


def cad_results(root, format="dxf", reader="dwgread"):
    stage = "cad" if format == "dxf" else "dwg"
    samples = json.loads((root / (stage + "-samples.json")).read_text())
    curved = "curved" if "curved-coarse" in samples["imports"] else "torus"
    coarse, fine = (samples["imports"][curved + "-" + label]["entities"] for label in ("coarse", "fine"))
    if not all(row.get("Face", 0) > 0 for row in (coarse, fine)):
        raise ValueError("The curved solid did not import with faces at both settings")
    annotations = {label: samples["imports"]["annotations-" + label]["entities"] for label in ("off", "native")}
    modes = {}
    for name in samples["exports"]:
        path = root / f"{name}.{format}"
        modes[name] = dxf_counts(path) if format == "dxf" else dwg_counts(path, reader)
    summary = {
        "coarse_fine_faces": [coarse["Face"], fine["Face"]],
        "coarse_fine_edges": [coarse.get("Edge", 0), fine.get("Edge", 0)],
        "tessellation_changed": coarse != fine,
        "annotation_entities": annotations,
        "annotation_text_or_dimension_changed": any(
            annotations["off"].get(k, 0) != annotations["native"].get(k, 0)
            for k in ("Text", "DimensionLinear", "DimensionRadial")
        ),
        format + "_entity_types": modes,
        "subd_polyface_changed": modes["subd"]["MESH"] > modes["polyface"]["MESH"]
        and modes["polyface"]["POLYFACE"] > modes["subd"]["POLYFACE"],
    }
    if format == "dwg":
        if not modes["subd"]["MESH"] + modes["subd"]["POLYFACE"]:
            raise ValueError("Could not identify the DWG mesh entities")
        versions = {}
        for name in samples["exports"]:
            with (root / (name + ".dwg")).open("rb") as stream:
                versions[name] = stream.read(6).decode("ascii")
        summary["file_versions"] = versions
        summary["documented_export_controls"] = {
            "edges_changes_lines": modes["faces-and-edges"]["LINE"] > modes["subd"]["LINE"],
            "faces_flag_changes_meshes": modes["faces-and-edges"]["MESH"] > modes["edges-only"]["MESH"],
            "acad_version_changes_header": versions["acad-2000"] != versions["subd"],
        }
    return summary


def usd_stage_data(path):
    from PIL import Image
    from pxr import Sdf, Usd

    stage = Usd.Stage.Open(str(path))
    if not stage:
        raise ValueError(f"Unreadable USDA output {path}")
    prims = {}
    textures = []
    layer = path.read_text(encoding="utf-8")
    for prim in stage.TraverseAll():
        attributes = set()
        for attr in prim.GetAuthoredAttributes():
            attributes.add(attr.GetName())
            value = attr.Get()
            if isinstance(value, Sdf.AssetPath) and value.path:
                with Image.open(path.parent / value.path) as image:
                    rgba = image.convert("RGBA")
                    digest = hashlib.sha256(rgba.tobytes()).hexdigest()
                    textures.append([rgba.width, rgba.height, digest])
                    layer = layer.replace("@" + value.path + "@", f"@rgba/{rgba.width}x{rgba.height}/{digest}@")
        prims[str(prim.GetPath())] = sorted(attributes)
    if not textures:
        raise ValueError(f"The fixture did not produce authored texture bindings in {path}")
    return prims, sorted(textures), hashlib.sha256(layer.encode("utf-8")).hexdigest()


def usd_results(root):
    samples = json.loads((root / "usd-samples.json").read_text())
    outputs = {}
    for family in ("ruby_names", "native_names"):
        data = {}
        for variant in ("normal", "roundtrip", "baked"):
            assert samples[family][variant]["accepted"]
            data[variant] = usd_stage_data(root / family / variant / "model.usda")
        normal, normal_pixels, normal_layer = data["normal"]
        rich, _, roundtrip_layer = data["roundtrip"]
        paths = set(normal) | set(rich)
        outputs[family] = {
            "roundtrip_structure_changed": normal != rich,
            "normalized_usda_hashes": {variant: data[variant][2] for variant in data},
            "roundtrip_layer_changed": normal_layer != roundtrip_layer,
            "samples_of_different_prim_attributes": [{
                "path": name, "normal": normal.get(name), "roundtrip": rich.get(name)
            } for name in sorted(paths) if normal.get(name) != rich.get(name)][:20],
            "normal_texture_pixels": normal_pixels,
            "baked_texture_pixels": data["baked"][1],
            "baked_texture_pixels_changed": data["baked"][1] != normal_pixels,
        }
    return outputs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["usd", "cad", "dwg"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--dwg-reader", default="dwgread", help="LibreDWG dwgread executable for DWG files")
    args = parser.parse_args()
    output = usd_results(args.directory.resolve()) if args.stage == "usd" else cad_results(
        args.directory.resolve(), "dwg" if args.stage == "dwg" else "dxf", args.dwg_reader)
    print(json.dumps(output, indent=2))
