"""Public re-export of the generated model registry catalog — mirrors JS's
`import { QWEN3_600M_INST_Q4 } from '@qvac/sdk'`:

    from tetherto.qvac_sdk.models import QWEN3_600M_INST_Q4
    ...modelSrc=QWEN3_600M_INST_Q4.src...

A renamed model's old constant name still imports, with a DeprecationWarning
that names its replacement.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

# Re-exports both the names and _generated.models_registry's own
# __all__, so `from tetherto.qvac_sdk.models import *` downstream still respects it --
# the __all__ import looks unused to a linter but is what makes that work.
from ._generated.models_registry import *  # noqa: F403
from ._generated.models_registry import (
    ModelConstant,
    __all__,  # noqa: F401
    _deprecated_alias,
)

if not TYPE_CHECKING:

    def __getattr__(name: str) -> ModelConstant:
        # Deprecated aliases are left out of the runtime __all__, so the star
        # import above never copies them here. Naming one lands here
        # (PEP 562) and warns. Type checkers get the aliases from the star
        # import instead, and no __getattr__ that would accept any name.
        return _deprecated_alias(__name__, name)
