"""Package the two plugins from a built DeepSeek Harness source workspace."""

import argparse
import gzip
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PACKAGES = {
    "dsh-memory-host.tgz": "packages/host/memory",
    "dsh-memory-settings.tgz": "packages/client/ui-settings-memory",
}


def package_files(subpath, workspace):
    source = ROOT / subpath
    built = workspace / subpath
    manifest = json.loads((source / "package.json").read_bytes())
    release_peers = json.loads((ROOT / "scripts/release-peers.json").read_bytes())
    manifest["peerDependencies"] = release_peers[manifest["name"]]
    manifest.pop("devDependencies", None)
    manifest.pop("scripts", None)
    files = {
        "package.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode(),
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
    }
    for name in ("README.md", "README.zh.md", "THIRD_PARTY_NOTICES.md", "cordis.patch.yml"):
        files[name] = (source / name).read_bytes()

    for path in sorted((source / "src").rglob("*")):
        if path.is_file():
            relative = path.relative_to(source)
            if path.read_bytes() != (built / relative).read_bytes():
                raise ValueError(f"Build workspace contains different source: {relative}")
            if "src" in manifest["files"]:
                files[relative.as_posix()] = path.read_bytes()

    for path in sorted((built / "lib").rglob("*")):
        if not path.is_file() or not path.name.endswith((".js", ".d.ts", ".map")):
            continue
        relative = path.relative_to(built).as_posix()
        # Some incremental UI builds retain declarations from a removed invariant.ts.
        if relative.startswith("lib/types/invariant.") and not (source / "src/invariant.ts").exists():
            continue
        data = path.read_bytes()
        if relative in ("lib/index.js", "lib/client.js"):
            # Normalize build-machine paths in debugger comments without changing code or line numbers.
            data = re.sub(rb"(?m)^(\s*//#region [^\r\n]*?dsh-css:)[^\r\n]*?/src/client/",
                          rb"\g<1>src/client/", data)
            data = re.sub(rb"(?m)^([ \t]*//#region )[^\r\n]*?/node_modules/",
                          rb"\g<1>node_modules/", data)
        if relative == "lib/client.js.map":
            mapping = json.loads(data)
            mapping["sources"] = [
                "node_modules/" + item.rsplit("/node_modules/", 1)[1] if "/node_modules/" in item else item
                for item in mapping["sources"]
            ]
            data = json.dumps(mapping, ensure_ascii=False, separators=(",", ":")).encode()
        files[relative] = data
    for condition in manifest["exports"].values():
        for target in condition.values() if isinstance(condition, dict) else [condition]:
            if "*" not in target and target.removeprefix("./") not in files:
                raise ValueError(f"{manifest['name']} is missing its export {target}")
    return files


def write_package(destination, files):
    with destination.open("wb") as raw, gzip.GzipFile(fileobj=raw, filename="", mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, data in sorted(files.items()):
                info = tarfile.TarInfo("package/" + name)
                info.size = len(data)
                info.mode = 0o644
                archive.addfile(info, io.BytesIO(data))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path, help="DSH workspace with built plugin lib directories")
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    checksums = []
    for name, subpath in PACKAGES.items():
        path = args.out / name
        write_package(path, package_files(subpath, args.workspace))
        checksums.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {name}\n")
    (args.out / "SHA256SUMS").write_text("".join(checksums), encoding="utf-8")
    print("".join(checksums), end="")


if __name__ == "__main__":
    main()
