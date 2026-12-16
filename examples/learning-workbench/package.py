"""Package the learning-workbench example from its public files."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from workbench_app import package, package_cli


def build_package(output):
    return package('learning-workbench', output)


if __name__ == '__main__':
    package_cli('learning-workbench')
