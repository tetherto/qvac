"""The generated seeding stubs send what the contract names, and the load and
download requests no longer take `seed`."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from tetherto.qvac_sdk import methods
from tetherto.qvac_sdk._generated.error_codes import SERVER_ERROR_CODES
from tetherto.qvac_sdk.schemas import (
    DownloadAssetRequest,
    GetSeedingStatusRequest,
    LoadModelRequest,
    SeedModelRequest,
    StopSeedingRequest,
)

KEY = "ab" * 32


class ReplyTransport:
    def __init__(self, reply: dict[str, Any]) -> None:
        self.reply = reply
        self.sent: list[dict[str, Any]] = []

    async def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.sent.append(payload)
        return self.reply


async def test_seed_model_sends_the_source_and_a_named_address() -> None:
    transport = ReplyTransport(
        {
            "type": "seedModel",
            "success": True,
            "source": {
                "src": f"pear://{KEY}/mine.gguf",
                "sha256Checksum": "c" * 64,
                "expectedSize": 42,
            },
            "addressType": "dedicated",
            "addressName": "mine",
            "addressKey": KEY,
            "state": "seeding",
        }
    )
    request = SeedModelRequest.model_validate(
        {
            "type": "seedModel",
            "modelSrc": "/models/mine.gguf",
            "address": {"name": "mine"},
        }
    )
    response = await methods.seed_model(transport, request)  # type: ignore[arg-type]

    assert transport.sent == [
        {
            "type": "seedModel",
            "modelSrc": "/models/mine.gguf",
            "address": {"name": "mine"},
        }
    ]
    assert response.source is not None
    assert response.source.src == f"pear://{KEY}/mine.gguf"
    assert response.address_type is not None
    assert response.address_type.value == "dedicated"
    assert response.address_key == KEY
    assert response.state is not None and response.state.value == "seeding"


def test_the_address_takes_a_name_and_no_key_material() -> None:
    with pytest.raises(ValidationError):
        SeedModelRequest.model_validate(
            {
                "type": "seedModel",
                "modelSrc": "/models/mine.gguf",
                "address": {"name": "mine", "key": KEY},
            }
        )


async def test_stop_seeding_and_status_round_trip() -> None:
    stop = ReplyTransport({"type": "stopSeeding", "success": True, "stopped": 1})
    for payload in (
        {"type": "stopSeeding", "modelSrc": "registry://hf/a/b.gguf"},
        {"type": "stopSeeding", "address": {"name": "mine"}},
        {"type": "stopSeeding", "all": True},
    ):
        request = StopSeedingRequest.model_validate(payload)
        response = await methods.stop_seeding(stop, request)  # type: ignore[arg-type]
        assert response.stopped == 1
        assert stop.sent[-1] == payload

    status = ReplyTransport(
        {
            "type": "getSeedingStatus",
            "success": True,
            "enabled": False,
            "owner": True,
            "uploadLimitBytesPerSecond": 1048576,
            "seeds": [],
        }
    )
    reply = await methods.get_seeding_status(
        status,  # type: ignore[arg-type]
        GetSeedingStatusRequest.model_validate({"type": "getSeedingStatus"}),
    )
    assert reply.enabled is False and reply.owner is True
    assert reply.upload_limit_bytes_per_second == 1048576


@pytest.mark.parametrize(
    ("model", "payload"),
    [
        (
            LoadModelRequest,
            {
                "type": "loadModel",
                "modelSrc": "/models/a.gguf",
                "modelType": "llamacpp-completion",
                "modelConfig": {},
            },
        ),
        (DownloadAssetRequest, {"type": "downloadAsset", "assetSrc": "/models/a.gguf"}),
    ],
)
def test_load_and_download_requests_refuse_seed(
    model: Any, payload: dict[str, Any]
) -> None:
    assert model.model_validate(payload)
    with pytest.raises(ValidationError, match="seed"):
        model.model_validate({**payload, "seed": True})


def test_the_seeding_error_codes_are_generated() -> None:
    assert SERVER_ERROR_CODES["SEED_OPTION_REMOVED"] == 53023
    assert SERVER_ERROR_CODES["SEEDING_OWNED_BY_ANOTHER_PROCESS"] == 53024
    assert SERVER_ERROR_CODES["SEEDING_FAILED"] == 53025
    assert SERVER_ERROR_CODES["SEEDING_SOURCE_NOT_SUPPORTED"] == 53026
