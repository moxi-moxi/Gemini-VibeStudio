"""经 Proxy 的 Streamable HTTP 端到端冒烟：列工具并调用几个只读工具。"""
import asyncio
import json
import pathlib
import sys

from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

_ROOT = pathlib.Path(__file__).resolve().parents[1]
_CFG = json.loads((_ROOT / "config" / "studio.json").read_text(encoding="utf-8-sig"))
_PROXY = _CFG.get("proxy", {})
URL = f"http://{_PROXY.get('host', '127.0.0.1')}:{int(_PROXY.get('port', 33006))}{_PROXY.get('path', '/mcp')}"


async def main():
    async with streamablehttp_client(URL) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            tools = (await s.list_tools()).tools
            names = [t.name for t in tools]
            print(f"工具总数: {len(names)}")
            print(", ".join(names))
            for need in ("get_project_context", "run_command", "office_read", "platform_status"):
                if not any(n.endswith(need) for n in names):
                    print("缺失:", need)
                    sys.exit(1)
            pick = lambda x: next(n for n in names if n.endswith(x))
            res = await s.call_tool(pick("inspect_ports"), {"ports": [33006, 8000]})
            print("inspect_ports ->", res.content[0].text)
            res = await s.call_tool(pick("run_command"), {"command": "rtk git --version"})
            print("run_command ->", res.content[0].text[:200])
            res = await s.call_tool(pick("manage_workspaces"), {"action": "list"})
            print("manage_workspaces ->", res.content[0].text[:300])


asyncio.run(main())
