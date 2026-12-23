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
