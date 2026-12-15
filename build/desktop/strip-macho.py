"""Linux cross-check only. macOS runners use Apple's codesign."""
import pathlib
import sys
import lief

path = pathlib.Path(sys.argv[1])
binaries = lief.MachO.parse(str(path))
binary = binaries.at(0)
assert binary.header.cpu_type.name == {"arm64": "ARM64", "x64": "X86_64"}[sys.argv[2]]
if binary.has_code_signature:
    assert binary.remove_signature()
    binary.write(str(path) + ".tmp")
    pathlib.Path(str(path) + ".tmp").replace(path)
