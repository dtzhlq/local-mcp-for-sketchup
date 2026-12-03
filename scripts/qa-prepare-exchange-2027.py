"""Prepare a synthetic DXF and texture plus the ezdxf project's curved ACIS fixture.

Usage: uv run --with ezdxf --with pillow python scripts/qa-prepare-exchange-2027.py DIRECTORY
"""
import argparse
import hashlib
import json
import subprocess
import tempfile
from collections import Counter
import urllib.request
from pathlib import Path


TORUS_URL = "https://raw.githubusercontent.com/mozman/ezdxf/0b47fdf646d0d913232e056c1be0c235e580d0b7/exploration/acis/torus_r2000.dxf"
TORUS_DIGEST = "d630733aaeb3702a374ad9fef4f4dfaa4001eb6a7f82f72ef2f780ddcdac197e"


def prepare(directory):
    import ezdxf
    from PIL import Image

    directory.mkdir(parents=True, exist_ok=True)
    torus = directory / "torus.dxf"
    if not torus.exists():
        with urllib.request.urlopen(TORUS_URL, timeout=20) as request:
            data = request.read()
        if hashlib.sha256(data).hexdigest() != TORUS_DIGEST:
            raise ValueError("The pinned curved DXF fixture digest changed")
        with torus.open("xb") as target:
            target.write(data)
    assert hashlib.sha256(torus.read_bytes()).hexdigest() == TORUS_DIGEST
    assert len(ezdxf.readfile(torus).modelspace().query("3DSOLID")) > 0

    annotation = directory / "annotation.dxf"
    if not annotation.exists():
        drawing = ezdxf.new("R2010", setup=True)
        space = drawing.modelspace()
        space.add_text("ALMA CAD test", dxfattribs={"height": 5, "insert": (0, 10)})
        space.add_line((0, 0), (100, 0))
        space.add_linear_dim(base=(0, -10), p1=(0, 0), p2=(100, 0)).render()
        hatch = space.add_hatch()
        hatch.set_pattern_fill("ANSI31", scale=4)
        hatch.paths.add_polyline_path([(0, 20), (40, 20), (40, 60), (0, 60)], is_closed=True)
        drawing.saveas(annotation)
    assert {"DIMENSION", "TEXT", "HATCH"} <= {entity.dxftype() for entity in ezdxf.readfile(annotation).modelspace()}

    texture = directory / "checker.png"
    if not texture.exists():
        image = Image.new("RGB", (16, 16))
        image.putdata([(200, 45, 80) if (x // 4 + y // 4) % 2 else (40, 175, 215)
                       for y in range(16) for x in range(16)])
        image.save(texture)
    return {"torus_url": TORUS_URL, "files": {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (annotation, torus, texture)
    }}


def prepare_dwg(directory, destination, writer, reader):
    # Record and check the actual embedded SAT, including its final record.
    torus = (directory / "torus.dxf").read_bytes()
    if hashlib.sha256(torus).hexdigest() != TORUS_DIGEST:
        raise ValueError("Unexpected curved-body source")
    lines = iter(torus.splitlines())
    tags = [(int(code), value) for code, value in zip(lines, lines)]
    solid = tags.index((0, b"3DSOLID")) + 1
    body = []
    for code, value in tags[solid:]:
        if code == 0:
            break
        if code in (1, 3):
            body.append(value)
    payload = b"\n".join(body).rstrip()
    # LibreDWG 0.14 shortens this SAT block's tail. Trailing whitespace in
    # the final DXF text record keeps all source records intact in the DWG.
    last = body[-1]
    if torus.count(last) != 1:
        raise ValueError("Ambiguous final ACIS record")
    destination.mkdir(parents=True, exist_ok=True)
    results = {}
    with tempfile.TemporaryDirectory() as scratch:
        work = Path(scratch)
        padded = work / "torus.dxf"
        padded.write_bytes(torus.replace(last, last + b" " * 16))
        for source in (padded, directory / "annotation.dxf"):
            out = work / (source.stem + ".dwg")
            subprocess.run([writer, "--as", "r2000", "-o", out, source], check=True, capture_output=True)
            parsed = subprocess.run([reader, "-O", "JSON", out], check=True, capture_output=True)
            objects = json.loads(parsed.stdout)["OBJECTS"]
            counts = Counter(o["entity"] for o in objects if "entity" in o)
            proof = {"entity_counts": counts}
            if source == padded:
                solids = [o for o in objects if o.get("entity") == "3DSOLID"]
                if len(solids) != 1 or not any("torus-surface " in line for line in solids[0]["acis_data"]):
                    raise ValueError("Missing curved torus surface")
                recovered = b"".join(bytes.fromhex(part) for part in solids[0]["encr_sat_data"]).rstrip()
                if recovered != payload:
                    raise ValueError("ACIS payload differs from the pinned DXF source")
                proof["source_matched_sat_sha256"] = hashlib.sha256(payload).hexdigest()
                proof["source_matched_sat_records"] = len(body)
            elif not all(counts[k] for k in ("TEXT", "DIMENSION_LINEAR", "HATCH", "LINE")):
                raise ValueError("Annotation fixture lost a required CAD entity")
            data = out.read_bytes()
            proof["sha256"] = hashlib.sha256(data).hexdigest()
            with (destination / out.name).open("xb") as file:
                file.write(data)
            results[out.name] = proof
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--dwg-output", type=Path, help="Create verified DWGs from the prepared DXFs in a fresh directory")
    parser.add_argument("--dwg-writer", default="dxf2dwg")
    parser.add_argument("--dwg-reader", default="dwgread")
    args = parser.parse_args()
    result = (prepare_dwg(args.directory, args.dwg_output, args.dwg_writer, args.dwg_reader)
              if args.dwg_output else prepare(args.directory))
    print(json.dumps(result, indent=2))
