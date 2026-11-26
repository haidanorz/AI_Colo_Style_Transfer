from __future__ import annotations

import argparse
import socket
import threading
import webbrowser

try:
    import uvicorn
except ImportError as exc:  # pragma: no cover - 环境问题，给一句人话
    raise SystemExit(
        "缺少 uvicorn。请先安装依赖：\n"
        "  python -m pip install -r requirements.txt\n"
        "然后用同一个解释器运行 python -m colorui"
    ) from exc

from .app import create_app


def _free_port(start: int, span: int = 25) -> int:
    for port in range(start, start + span):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise SystemExit(f"从 {start} 起连续 {span} 个端口都被占用，请用 --port 指定。")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m colorui", description="调色工作台 · 本地界面")
    parser.add_argument("--port", type=int, default=8765, help="起始端口（被占用时顺延）")
    parser.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args(argv)

    port = _free_port(args.port)
    url = f"http://127.0.0.1:{port}/"
    print("调色工作台")
    print(f"  地址：{url}")
    print("  调色会写会话并驱动 Lightroom；建档会写你指定的目录。")
    if not args.no_open:
        threading.Timer(0.9, lambda: webbrowser.open(url)).start()

    uvicorn.run(create_app(), host="127.0.0.1", port=port, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
