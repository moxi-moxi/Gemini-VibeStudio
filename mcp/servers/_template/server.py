"""扩展模板：复制本目录为 mcp/servers/ext_xxx/，改名后在 config/mcp-registry.json 注册即可。
注意：stdio 传输下严禁向 stdout 打印任何内容，日志请写 stderr 或 state/logs。"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "common"))

from mcp.server.fastmcp import FastMCP  # noqa: E402
from mcp.types import ToolAnnotations  # noqa: E402

import workspace as W  # noqa: E402  # 可复用多工作区解析与沙箱
from audit import audit  # noqa: E402

mcp = FastMCP("ext-template")
RO = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


@mcp.tool(annotations=RO)
def hello(name: str = "world", workspace: str = "") -> str:
    """示例工具：返回问候与当前主工作区。"""
    audit("hello", name)
    return f"你好 {name}！主工作区: {W.primary_alias()}"


if __name__ == "__main__":
    mcp.run(transport="stdio")
