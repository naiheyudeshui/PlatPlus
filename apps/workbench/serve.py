"""Start from any working directory: python /path/to/PlatPlus/apps/workbench/serve.py."""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'platform/backend'))
from server import create_server

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='PlatPlus reference workbench, loopback only')
    parser.add_argument('--port', type=int, default=18833)
    parser.add_argument('--data-dir', type=Path, default=ROOT / 'build/official-data')
    parser.add_argument('--seed', action='store_true', help='Add synthetic verification records')
    args = parser.parse_args()
    server = create_server(args.port, data_dir=args.data_dir, seed=args.seed)
    print(f'PlatPlus: http://127.0.0.1:{server.server_port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
