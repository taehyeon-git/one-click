import os
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.config import BACKEND_DIR, Settings


def test_environment_overrides_dotenv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    dotenv = tmp_path / ".env"
    dotenv.write_text("APP_ENV=development\nAPI_DOCS_ENABLED=false\n", encoding="utf-8")
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.delenv("API_DOCS_ENABLED", raising=False)
    settings = Settings(_env_file=dotenv)
    assert settings.app_env == "test"
    assert settings.api_docs_enabled is False


def test_relative_database_path_is_independent_of_cwd(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    settings = Settings(_env_file=None, database_path="var/example.sqlite3")
    assert settings.database_path == BACKEND_DIR / "var" / "example.sqlite3"
    assert not (tmp_path / "var").exists()


def test_invalid_environment_and_ephemeral_database_are_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, app_env="typo")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, database_path=":memory:")


@pytest.mark.parametrize("source", ["environment", "dotenv"])
def test_invalid_settings_do_not_print_values(
    source: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sentinel = "private-config-sentinel"
    if source == "environment":
        monkeypatch.setenv("APP_ENV", sentinel)
        dotenv = None
    else:
        dotenv = tmp_path / ".env"
        dotenv.write_text(f"UNKNOWN_API_KEY={sentinel}\n", encoding="utf-8")
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=dotenv)
    assert sentinel not in str(error.value)


def test_importing_factory_does_not_load_runtime_settings(tmp_path: Path) -> None:
    database = tmp_path / "must-not-be-created.sqlite3"
    environment = {
        **os.environ,
        "APP_ENV": "private-invalid-environment",
        "DATABASE_PATH": str(database),
        "API_DOCS_ENABLED": "invalid-boolean",
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from app.application import create_app; assert callable(create_app)",
        ],
        cwd=BACKEND_DIR,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert not database.exists()
