"""A client of the contract."""

from ._generated.models import *
from ._generated.models import __all__ as _models
from .api import Run, inspect, open, read, secret
from .methods import *
from .methods import __all__ as _methods

_OWN = ["Run", "inspect", "open", "read"]
__all__ = sorted((set(_OWN) | set(_models) | set(_methods)) - {"missing"})
