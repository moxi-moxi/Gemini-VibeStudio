"""通过真实 stdio MCP 协议连接每个 Server 并列出工具。"""
import asyncio
import os
import pathlib
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = pathlib.Path(__file__).resolve().parents[1]
PY = str(ROOT / ".venv" / "Scripts" / "python.exe")
SERVERS = ["core_coder", "core_exec", "ext_office", "_template"]


async def list_tools(name):
    params = StdioServerParameters(command=PY, args=[str(ROOT / "mcp" / "servers" / name / "server.py")],
                                   env={**os.environ, "STUDIO_ROOT": str(ROOT)})
    async with stdio_client(params) as (r, w):
        async with ClientSession(r, w) as s:
            await s.initialize()
            tools = (await s.list_tools()).tools
            return [t.name for t in tools]


async def main():
    ok = True
    for n in SERVERS:
        try:
            t = await asyncio.wait_for(list_tools(n), 30)
            print(f"[OK] {n}: {len(t)} 工具 -> {', '.join(t)}")
        except Exception as e:
            ok = False
            print(f"[FAIL] {n}: {e!r}")
    sys.exit(0 if ok else 1)

asyncio.run(main())
