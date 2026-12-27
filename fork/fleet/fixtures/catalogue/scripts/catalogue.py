import pathlib
import tomllib

ROOT = pathlib.Path(__file__).resolve().parent.parent


def projects():
    return tomllib.loads((ROOT / "data" / "projects.toml").read_text())["projects"]
