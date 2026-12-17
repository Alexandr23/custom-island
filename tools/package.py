"""Create a portable demo, without node_modules or third-party map tiles."""
import json
import shutil
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
out_zip = root / "public" / "island-kit.zip"
out_dir = root / "public" / "island-kit"
island = root / "public" / "island"

# Everything another project needs to redraw overlays, terrain and tiles.
required = [
    "README.md",
    "KIT.md",
    "INTEGRATION.md",
    "index.html",
    "island.json",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "vite.config.ts",
    "requirements.txt",
    "src/island.ts",
    "src/countries.ts",
    "src/posts.ts",
    "src/coverage.ts",
    "src/arrows.ts",
    "src/flyover.ts",
    "src/main.ts",
    "src/style.css",
    "tools/generate.py",
    "tools/countries.py",
    "tools/mbtiles.py",
    "tools/package.py",
    "tests/island.test.mjs",
    "public/contour.svg",
    "public/island/manifest.json",
    "public/island/perimeter.geojson",
    "public/island/us.geojson",
    "public/island/enemy.geojson",
    "public/island/countries.geojson",
    "public/island/us-posts.geojson",
    "public/island/coverage.geojson",
    "public/island/arrows.geojson",
    "public/island/country-mask.png",
    "public/island/coverage-mask.png",
    "public/island/ocean.webp",
    "public/island/imagery.mbtiles",
    "public/island/terrain.mbtiles",
]

patterns = [
    "README.md", "KIT.md", "INTEGRATION.md", "index.html", "*.json",
    "vite.config.ts", "src/*", "tools/*.py", "requirements.txt",
    "public/island/**/*", "public/contour.svg", "tests/*.mjs",
]


def _manifest_keys(kind: str) -> set[str]:
    data = json.loads((island / "manifest.json").read_text())
    return {key for level in data[kind] for key in level}


def _tile_keys(folder: Path, suffix: str) -> set[str]:
    return {path.stem for path in folder.rglob(f"*{suffix}")}


def write_kit_readme():
    dem = sorted((island / "dem").rglob("*.bin"))
    imagery = sorted((island / "imagery").rglob("*.webp"))
    shapes = [
        "perimeter.geojson — closed island shoreline",
        "us.geojson / enemy.geojson / countries.geojson — country polygons",
        "us-posts.geojson — cyan border-post points",
        "coverage.geojson + coverage-mask.png — merged 30 km post range",
        "arrows.geojson — 3 enemy + 3 sea threat arrows",
        "country-mask.png — signed-distance country reveal overlay",
    ]
    lines = [
        "# Island kit contents",
        "",
        "Unpack this archive at a project root, run `npm ci && npm run dev`, and serve",
        "over HTTP. Copy `public/island/` plus the Cesium modules under `src/` into",
        "another CesiumJS app to reproduce the same drawings, DEM and imagery.",
        "",
        "## Shapes and overlays",
        "",
        *[f"- `public/island/{item}`" for item in shapes],
        "",
        "## Terrain and tiles",
        "",
        f"- `public/island/dem/**` — {len(dem)} geographic heightmap tiles (`.bin`)",
        f"- `public/island/imagery/**` — {len(imagery)} geographic imagery tiles (`.webp`)",
        "- `public/island/ocean.webp` — water tint under the island imagery",
        "- `public/island/manifest.json` — bounds, peak, tile index lists",
        "- `public/island/imagery.mbtiles` — Web Mercator RGBA overlay archive",
        "- `public/island/terrain.mbtiles` — Web Mercator Terrain-RGB DEM archive",
        "",
        "## Settings and code",
        "",
        "- `island.json` — generator settings (coast, mountains, country split)",
        "- `src/island.ts` — Cesium terrain + imagery provider",
        "- `src/countries.ts` / `posts.ts` / `coverage.ts` / `arrows.ts` — overlays",
        "- `src/flyover.ts` — promo camera + reveal timeline",
        "- `src/style.css` — threat-arrow SVG styling",
        "- `tools/*.py` — regenerate shapes, DEM, imagery and this kit",
        "- `INTEGRATION.md` — step-by-step reuse in another Cesium project",
        "",
        "The demo does not call remote tile or terrain APIs (no Esri, no Cesium ion).",
        "Third-party satellite basemap and Cesium World Terrain are not redistributed.",
        "",
    ]
    (root / "KIT.md").write_text("\n".join(lines))


def validate():
    missing = [path for path in required if not (root / path).is_file()]
    if missing:
        raise SystemExit("Island kit missing required files:\n- " + "\n- ".join(missing))
    dem_disk = _tile_keys(island / "dem", ".bin")
    img_disk = _tile_keys(island / "imagery", ".webp")
    dem_manifest = _manifest_keys("dem")
    img_manifest = _manifest_keys("imagery")
    if dem_disk != dem_manifest:
        raise SystemExit(
            f"DEM tiles ({len(dem_disk)}) do not match manifest ({len(dem_manifest)})"
        )
    if img_disk != img_manifest:
        raise SystemExit(
            f"Imagery tiles ({len(img_disk)}) do not match manifest ({len(img_manifest)})"
        )


def build():
    write_kit_readme()
    validate()
    files = sorted({p for pattern in patterns for p in root.glob(pattern) if p.is_file()})
    # Never nest a previous unpacked kit or the zip inside itself.
    files = [
        path for path in files
        if "public/island-kit" not in path.as_posix()
        and path.name != "island-kit.zip"
    ]
    names = {path.relative_to(root).as_posix() for path in files}
    missing = [path for path in required if path not in names]
    if missing:
        raise SystemExit("Pack patterns omitted required files:\n- " + "\n- ".join(missing))

    with ZipFile(out_zip, "w") as archive:
        for path in files:
            entry = ZipInfo(path.relative_to(root).as_posix())
            archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)

    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    with ZipFile(out_zip) as archive:
        archive.extractall(out_dir)

    dem_n = len(_tile_keys(island / "dem", ".bin"))
    img_n = len(_tile_keys(island / "imagery", ".webp"))
    print(
        f"island kit: {len(files)} files, {dem_n} DEM tiles, {img_n} imagery tiles → "
        f"{out_zip.relative_to(root)} and {out_dir.relative_to(root)}/"
    )


if __name__ == "__main__":
    build()
