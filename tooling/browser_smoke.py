"""Check the learning workbench from relocated source in a narrow browser window."""

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--python', type=Path, required=True, help='Python with the locked dependencies installed')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='platplus-relocated-') as directory:
        relocated = Path(directory) / 'source'
        shutil.copytree(ROOT, relocated, ignore=shutil.ignore_patterns(
            '.git', '.venv', 'node_modules', 'build', 'data', '__pycache__'))
        with subprocess.Popen(
            [str(args.python.resolve()), '-X', 'utf8', str(relocated / 'examples/learning-workbench/run.py'), '--port', '0'],
            cwd=directory, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8',
        ) as service:
            try:
                line = service.stdout.readline().strip()
                url = 'http://' + line.partition('http://')[2]
                if urlsplit(url).hostname != '127.0.0.1':
                    raise RuntimeError(line + ' ' + service.stderr.read())
                with sync_playwright() as playwright:
                    edge = playwright.chromium.launch(channel='msedge')
                    page = edge.new_page(viewport={'width': 1280, 'height': 850})
                    failures = []
                    page.on('pageerror', lambda error: failures.append(str(error)))
                    page.on('response', lambda response: failures.append(f'{response.status} {response.url}')
                            if response.status >= 400 else None)
                    try:
                        page.goto(url, wait_until='networkidle')
                        review = page.locator('.wb-bsp-leaf[data-plugin-id="study.review"]')
                        review.wait_for()
                        page.locator('.wb-bsp-leaf[data-plugin-id="study.mindmap"]').wait_for()
                        page.set_viewport_size({'width': 390, 'height': 844})
                        page.evaluate("""localStorage.setItem('workbench-theme',
                            JSON.stringify({version: 4, mode: 'dark', preset: 'graphite'}))""")
                        def pause_startup(route):
                            route.fulfill(status=200, content_type='text/javascript', body='')

                        page.route('**/app.mjs', pause_startup)
                        page.reload()
                        assert page.locator('#workbench-loading').is_visible()
                        assert page.locator('html').get_attribute('data-theme') == 'dark'
                        assert page.locator('.app-shell').is_hidden()
                        for text in ('打开 Hello', '新增示例窗格', '切换明暗', '重置示例'):
                            assert page.get_by_role('button', name=text, exact=True).count() == 0
                        page.unroute('**/app.mjs', pause_startup)
                        page.reload(wait_until='networkidle')
                        review.wait_for()
                        assert page.locator('#workbench-loading').is_hidden()
                        assert page.locator('html').get_attribute('data-theme') == 'dark'
                        assert page.evaluate('document.documentElement.scrollWidth') <= 390
                        assert not failures, failures
                    finally:
                        edge.close()
            finally:
                service.terminate()
                service.wait(timeout=10)
    print('Edge: relocated learning workbench, plugin resources and narrow viewport passed')


if __name__ == '__main__':
    main()
