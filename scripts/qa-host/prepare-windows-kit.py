"""Stage the verified Windows and RBZ artifacts for an interactive 2026 host test."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import zipfile

def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()

parser = argparse.ArgumentParser()
parser.add_argument("candidate", type=Path, help="Candidate directory with verification.json and original archives")
parser.add_argument("empty_skp", type=Path, help="Existing blank SKP readable in SketchUp 2026")
parser.add_argument("output_zip", type=Path, help="New, private transport kit; candidate archives are copied verbatim")
args = parser.parse_args()
original = args.candidate / "verification.json"
manifest = json.loads(original.read_text())
if args.output_zip.exists():
    parser.error("A new output path is required")
base = Path(__file__).resolve().parent
files = [base / name for name in ("RUN-WINDOWS-2026.cmd", "run-windows-kit.ps1", "windows-2026.ps1", "legacy-2026.mjs", "legacy-2026.rb")]
for target in ("win32-x64", "rbz"):
    rows = [a for a in manifest["artifacts"] if a["target"] == target]
    if len(rows) != 1:
        parser.error(f"Expected one {target} artifact")
    row = rows[0]
    if Path(row["file"]).name != row["file"]:
        parser.error("An archive filename contains a directory")
    f = args.candidate / row["file"]
    if f.stat().st_size != row["bytes"] or digest(f) != row["sha256"]:
        parser.error(f"Archive mismatch for {f}")
    files.append(f)
with tempfile.TemporaryDirectory(dir=args.output_zip.parent) as temp:
    result = Path(temp) / "kit.zip"
    with zipfile.ZipFile(result, "x", compression=zipfile.ZIP_STORED) as archive:
        for f in [original, *files]:
            archive.write(f, f.name)
        instructions = (
            "Windows 版 SketchUp 2026 实机验收\r\n\r\n"
            "1. 先保存自己正在编辑的模型，关闭所有 SketchUp 窗口。\r\n"
            "2. 在资源管理器中解压整个 ZIP，再双击 RUN-WINDOWS-2026.cmd。\r\n"
            "3. 如果 SketchUp 显示登录窗口，请在 Windows 桌面完成登录。\r\n"
            "4. 测试结束后，把启动文件旁最新的 results-* 文件夹交回。"
            "成功时其中有 verified.json 和 closed.json，失败时有 diagnostic.json。\r\n"
        )
        archive.writestr("WINDOWS-README.txt", instructions.encode("utf-8-sig"))
        archive.write(args.empty_skp, "fixture.skp")
        archive.writestr("fixture.sha256", digest(args.empty_skp) + "\n")
    with args.output_zip.open("xb") as dest, result.open("rb") as source:
        shutil.copyfileobj(source, dest)
print(json.dumps({"path":str(args.output_zip.resolve()), "sha256":digest(args.output_zip), "bytes":args.output_zip.stat().st_size}))
