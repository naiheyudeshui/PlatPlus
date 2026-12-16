r"""Capture the old and current shell for structure comparison.

Run with the docs Playwright environment:
  D:\system\3dStudio\.docs-venv\Scripts\python.exe tooling/browser/compare_shell.py
"""
from __future__ import annotations

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

VIEWPORTS = {"desktop": {"width": 1440, "height": 1000}, "phone": {"width": 390, "height": 844}}


def inspect(page) -> dict:
    return page.evaluate(
        """() => {
          const ws = document.querySelector('.wb-bsp-workspace, #workspace');
          const host = ws?.querySelector(':scope > .wb-bsp-host') || document.querySelector('.wb-bsp-host');
          return {
            workspace: ws ? {id: ws.id, cls: ws.className} : null,
            host: host ? {tag: host.tagName, cls: host.className} : null,
            leaf: document.querySelector('.wb-bsp-leaf')?.className || null,
            docks: document.querySelectorAll('.wb-dock-group').length,
            pins: document.querySelectorAll('.wb-launcher-shortcut').length,
            systemTools: document.querySelectorAll('[data-system-tool]').length,
          };
        }"""
    )


def capture(page, name: str, output: Path):
    page.screenshot(path=str(output / f"{name}.png"))
    return inspect(page)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--old-url", default="http://10.0.0.107:18033/")
    parser.add_argument("--new-url", default="http://127.0.0.1:18835/")
    parser.add_argument("--out", default="build/shell-compare")
    args = parser.parse_args()
    output = Path(args.out)
    output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu"])
        for label, url in (("old", args.old_url), ("new", args.new_url)):
            for size, viewport in VIEWPORTS.items():
                page = browser.new_page(viewport=viewport)
                page.goto(url, wait_until="networkidle", timeout=60000)
                page.wait_for_timeout(800)
                print(label, size, capture(page, f"{label}-{size}", output))
                page.close()
        browser.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
