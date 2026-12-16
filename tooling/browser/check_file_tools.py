"""Verify official visualizer upload and Mermaid editing through Edge in a temporary workspace."""

import sys
import tempfile
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "platform/backend"))
from server import create_server


def open_tool(page, label, plugin):
    page.locator(".app-launcher-button").click()
    page.locator(".wb-launcher-search-toggle").click()
    page.locator(".wb-launcher-panel-search").fill(label)
    page.locator(f'.wb-launcher-result[data-plugin-id="{plugin}"]').click()
    return page.locator(f'.wb-bsp-leaf[data-plugin-id="{plugin}"]').last


def check_visualizer(page, base):
    page.goto(base)
    pane = open_tool(page, "万用可视化", "official.universal-visualizer")
    with page.expect_response(lambda response: response.url.endswith("/api/platform/files/upload")) as received:
        pane.locator('input[type="file"]').set_input_files(
            {"name": "sample.json", "mimeType": "application/json", "buffer": b'{"hello": 42}'})
    assert received.value.ok, received.value.text()
    assert received.value.request.headers["x-platplus-plugin"] == "official.universal-visualizer"
    pane.locator("pre").filter(has_text='"hello": 42').wait_for()


def check_mermaid(page, base):
    page.goto(base)
    setting = "/api/platform/files/settings/plugin.official.mermaid-designer.documents"
    with page.expect_response(lambda response: response.request.method == "GET"
                              and response.url.endswith(setting)) as loaded:
        pane = open_tool(page, "图表画板", "official.mermaid-designer")
    assert loaded.value.ok, loaded.value.text()
    pane.locator('.wb-mermaid-template[data-template="flowchart"]').click()
    with page.expect_response(lambda response: response.request.method == "POST"
                              and response.url.endswith(setting)) as saved:
        pane.locator('button[data-action="save"]').click()
    assert saved.value.ok, saved.value.text()
    assert saved.value.request.headers["x-platplus-plugin"] == "official.mermaid-designer"
    pane.get_by_text("已保存", exact=True).wait_for()
    pane.locator('button[data-action="back"]').click()
    pane.locator(".wb-mermaid-list .wb-mermaid-unit-open").get_by_text("流程图", exact=True).wait_for()
    page.reload()
    pane.locator(".wb-mermaid-list .wb-mermaid-unit-open").get_by_text("流程图", exact=True).wait_for()


def main():
    with tempfile.TemporaryDirectory(prefix="platplus-file-tools-") as directory:
        server = create_server(0, data_dir=Path(directory))
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with sync_playwright() as playwright:
                edge = playwright.chromium.launch(channel="msedge")
                errors = []
                for check in (check_visualizer, check_mermaid):
                    page = edge.new_page(viewport={"width": 1600, "height": 1000})
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    page.on("response", lambda response: errors.append(f"{response.status} {response.url}")
                            if response.status >= 400 else None)
                    check(page, f"http://127.0.0.1:{server.server_port}/")
                    page.close()
                assert not errors, errors
                edge.close()
        finally:
            server.shutdown()
            server.server_close()
            worker.join()
    print("Edge: 万用可视化文件上传预览与 Mermaid 保存、重新打开通过")


if __name__ == "__main__":
    main()
