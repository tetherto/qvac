"""The app name the worker's storage goes under when the config sets none."""

from __future__ import annotations

import sys
import types

import pytest

from tetherto.qvac_sdk.bare_rpc_transport import BareRpcTransport, default_app_name


@pytest.fixture
def plain_main(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("QVAC_APP_NAME", raising=False)
    main = types.ModuleType("__main__")
    main.__spec__ = None
    monkeypatch.setitem(sys.modules, "__main__", main)


@pytest.mark.usefixtures("plain_main")
def test_the_entry_script_names_the_app(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["/home/me/tools/summarize.py", "--fast"])
    assert default_app_name() == "summarize.py"


@pytest.mark.usefixtures("plain_main")
def test_a_module_run_with_dash_m_names_the_app(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    main = sys.modules["__main__"]
    main.__spec__ = types.SimpleNamespace(name="acme.assistant.__main__")  # type: ignore[assignment]
    assert default_app_name() == "acme.assistant"


@pytest.mark.usefixtures("plain_main")
def test_qvac_app_name_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("QVAC_APP_NAME", " tool ")
    monkeypatch.setattr(sys, "argv", ["script.py"])
    assert default_app_name() == "tool"


@pytest.mark.usefixtures("plain_main")
def test_an_interactive_session_has_no_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["-c"])
    assert default_app_name() is None


@pytest.mark.usefixtures("plain_main")
def test_the_config_name_is_sent_as_given(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["script.py"])
    start = lambda: None  # noqa: E731
    assert BareRpcTransport(start, config={"appName": "mine"})._config["appName"] == "mine"  # type: ignore[arg-type]
    assert BareRpcTransport(start)._config["appName"] == "script.py"  # type: ignore[arg-type]
