r"""Browser contract check for the docked shell drag preview.

Run with the Playwright environment used by the design docs:
  D:\system\3dStudio\.docs-venv\Scripts\python.exe tooling\browser\check_shell.py
"""
from __future__ import annotations

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

EDGES = ("top", "right", "bottom", "left")


def check_edge(page, edge: str, output: Path) -> dict:
    page.evaluate(
        """edge => {
          const key = 'platplus.page-templates:dock-bars';
          const positions = {apps: edge, pages: edge, system: edge};
          localStorage.setItem(key, JSON.stringify({schema:'workbench.docks/v1', positions:{landscape:positions}}));
        }""",
        edge,
    )
    page.reload(wait_until="networkidle")
    page.wait_for_selector(".wb-bsp-leaf", timeout=10000)
    result = page.evaluate(
        """() => {
          const workspace = document.querySelector('#workspace');
          const host = workspace.querySelector(':scope > .wb-bsp-host');
          const leaf = document.querySelector('.wb-bsp-leaf');
          host.classList.add('is-live-pane-preview');
          const wr = host.getBoundingClientRect();
          leaf.style.left = '0px'; leaf.style.top = '0px';
          leaf.style.width = workspace.clientWidth + 'px';
          leaf.style.height = workspace.clientHeight + 'px';
          const lr = leaf.getBoundingClientRect();
          const docks = [...document.querySelectorAll('.wb-dock-group')].map(el => {
            const r = el.getBoundingClientRect();
            return {left:r.left, top:r.top, right:r.right, bottom:r.bottom};
          });
          const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          return {
            position: getComputedStyle(leaf).position,
            overflow: getComputedStyle(workspace).overflow,
            offsetParent: leaf.offsetParent?.id || leaf.offsetParent?.className || null,
            nestedHost: !!host,
            workspace: {left:wr.left, top:wr.top, right:wr.right, bottom:wr.bottom},
            leaf: {left:lr.left, top:lr.top, right:lr.right, bottom:lr.bottom},
            dockOverlap: docks.some(dock => overlap(lr, dock)),
          };
        }"""
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(output), full_page=False)
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:18835/")
    parser.add_argument("--out", default="build/shell-check")
    args = parser.parse_args()
    out = Path(args.out)
    failures = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu"])
        for edge in EDGES:
            page = browser.new_page(viewport={"width": 1440, "height": 1000})
            page.goto(args.base_url, wait_until="networkidle")
            result = check_edge(page, edge, out / f"drag-{edge}.png")
            print(edge, result)
            if result["position"] != "absolute":
                failures.append(f"{edge}: leaf is not absolute")
            if not result["nestedHost"]:
                failures.append(f"{edge}: missing #workspace > .wb-bsp-host")
            if "wb-bsp-host" not in str(result["offsetParent"]):
                failures.append(f"{edge}: containing block is {result['offsetParent']!r}, not the BSP host")
            if result["overflow"] not in ("hidden", "clip"):
                failures.append(f"{edge}: workspace does not clip the preview")
            if result["dockOverlap"]:
                failures.append(f"{edge}: preview overlaps a dock group")
            page.close()
        browser.close()
    if failures:
        print("FAIL")
        for failure in failures:
            print(" -", failure)
        return 1
    print("OK: drag preview stays inside the workspace for all four dock edges")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
