from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from ._generated import methods as _methods
from .methods import DescribeRequest

Mode = Literal["fast", "safe"]


@dataclass
class Run:
    """A call that is running."""

    text: str
    size: int = 2
    _handle: Any = None

    @property
    def done(self) -> bool:
        """Whether it ended."""
        return True

    async def stop(self) -> None:
        """Ends it."""


async def open(
    transport: Transport,
    *,
    engine: str,
    config: dict[str, Any] | None = None,
    mode: Mode = "fast",
    logger: Any = None,
    extra: Any = None,
) -> Run:
    """Opens an engine.

    - `engine` is a name of an engine, or of
      a plugin.
    - `logger` accepts any logger.
    """
    return await _send({"type": "open", "engine": engine, "config": config})


async def _send(payload: dict[str, Any]) -> Run:
    return await _methods.describe(payload)


def read(transport: Transport, **options: Any) -> list[str]:
    return list(_methods.read_stream(transport, options))


async def inspect(transport: Transport, name: str) -> dict[str, str | None]:
    return await _methods.open(transport, DescribeRequest(name=name))


def secret() -> None:
    """Not in `__all__`."""
