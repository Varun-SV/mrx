"""Serve one synthetic project through EviCortex's read-only MCP tools."""

from evicortex import ClaimInput, EviCortex, MemoryToolkit
from evicortex.mcp import MCPServer


def main() -> None:
    with EviCortex.open(":memory:") as memory:
        def record(project, city, date, source, supersedes=None):
            return memory.remember(
                namespace=project,
                source=source,
                content=f"The Lumen launch city is {city}.",
                occurred_at=date,
                recorded_at=date,
                claims=[ClaimInput("Lumen", "launch_city", city, supersedes=supersedes)],
            )

        original = record("lab/alpha", "Dublin", "2025-01-01", "brief/v1")
        record("lab/alpha", "Oslo", "2025-04-01", "brief/v2", original.claims[0].id)
        # Same question, different project. This must never reach either MRX role.
        record("lab/beta", "Tokyo", "2024-11-01", "other/brief")

        toolkit = MemoryToolkit(memory, namespace="lab/alpha", allow_write=False)
        MCPServer(toolkit).serve()


if __name__ == "__main__":
    main()
