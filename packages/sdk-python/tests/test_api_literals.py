"""The Literal types in tetherto.qvac_sdk._api hold exactly the values the
generated models accept."""

from __future__ import annotations

from enum import Enum
from typing import get_args

import pytest

from tetherto.qvac_sdk import _api as api
from tetherto.qvac_sdk._generated import models as generated


def _enum_values(enum: type[Enum]) -> set[str]:
    return {member.value for member in enum}


@pytest.mark.parametrize(
    ("generated_name", "literal"),
    [
        ("ModelFitPolicy", api.ModelFitPolicy),
        ("ModelFitStrategy", api.ModelFitStrategy),
    ],
)
def test_model_fit_literals_match_the_generated_enums(generated_name, literal):
    enum = getattr(generated, generated_name)
    assert _enum_values(enum) == set(get_args(literal))


def test_load_model_fit_keys_match_the_generated_model():
    fields = {
        field.alias or name
        for name, field in generated.LoadModelFit.model_fields.items()
    }
    assert fields == set(api._MODEL_FIT_KEYS.values())
