"""Serve one synthetic project through EviCortex's read-only MCP tools."""

import sys

from evicortex import ClaimInput, EviCortex, MemoryToolkit
from evicortex.mcp import MCPServer


def main() -> None:
    with EviCortex.open(":memory:") as memory:
        def record(project, city, date, source, supersedes=None, valid_from=None):
            # A date that differs from the record's own must be readable in the source.
            effective = f", effective {valid_from}" if valid_from else ""
            return memory.remember(
                namespace=project,
                source=source,
                content=f"The Lumen launch city is {city}{effective}.",
                occurred_at=date,
                recorded_at=date,
                claims=[
                    ClaimInput(
                        "Lumen", "launch_city", city, valid_from=valid_from, supersedes=supersedes
                    )
                ],
            )

        original = record("lab/alpha", "Dublin", "2025-01-01", "brief/v1")
        # Either way, nobody hears about Oslo before 1 April. When backdated, the April
        # record says the launch had already moved in mid-January.
        moved = "2025-01-15" if "--backdated" in sys.argv[1:] else None
        record("lab/alpha", "Oslo", "2025-04-01", "brief/v2", original.claims[0].id, moved)
        # Same question, different project. This must never reach either MRX role.
        record("lab/beta", "Tokyo", "2024-11-01", "other/brief")

        toolkit = MemoryToolkit(memory, namespace="lab/alpha", allow_write=False)
        MCPServer(toolkit).serve()


if __name__ == "__main__":
    main()
