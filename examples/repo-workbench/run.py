"""Launch the repository-management example over a private local SQLite workspace."""

import json
import sys
from contextlib import closing
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
API = '/api/repository-bundles'
SEED_REQUEST = 'repo-workbench-example-seed-v1'
sys.path.insert(0, str(HERE.parent))
from workbench_app import serve, start_server as start_app


def load_example(name):
    return json.loads((HERE / name).read_bytes())


def initialize_example(workbench):
    """Load the example once through the same host merge used by the transfer pane."""
    with closing(workbench.connect()) as con:
        seeded = con.execute('SELECT 1 FROM platplus_operation_log WHERE request_id = ?', (SEED_REQUEST,)).fetchone()
    if seeded:
        return
    bundle = load_example('seed.json')
    payload = {'bundle': bundle, 'applyConfiguration': False}
    preview = workbench.write(f'{API}/preview', payload)
    if preview['conflicts']:
        reasons = ', '.join(f'{item["key"]} {item["reason"]}' for item in preview['conflicts'])
        raise ValueError(f'无法载入仓库示例种子。{reasons}')
    workbench.write(f'{API}/import', {**payload, 'previewToken': preview['previewToken'], 'requestId': SEED_REQUEST})


def start_server(port, data_dir, *, empty=False):
    return start_app('repo-workbench', port, data_dir, empty=empty, load_demo=initialize_example)


if __name__ == '__main__':
    serve('repo-workbench', initialize_example)
