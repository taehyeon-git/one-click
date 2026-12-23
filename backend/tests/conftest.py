from pathlib import Path

import pytest

from app.config import Settings


@pytest.fixture
def settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Settings:
    for name in ("APP_ENV", "DATABASE_PATH", "API_DOCS_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    return Settings(
        _env_file=None,
        app_env="test",
        database_path=tmp_path / "private database % test" / "oneclick.sqlite3",
    )
