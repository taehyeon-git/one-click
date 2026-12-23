from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="forbid",
        hide_input_in_errors=True,
    )

    app_env: Literal["development", "test", "production"] = "development"
    database_path: Path = Path("var/oneclick.sqlite3")
    api_docs_enabled: bool = True

    @field_validator("database_path")
    @classmethod
    def resolve_database_path(cls, value: Path) -> Path:
        if str(value) == ":memory:":
            raise ValueError("Use a persistent SQLite file; in-memory databases are not supported.")
        expanded = value.expanduser()
        return (expanded if expanded.is_absolute() else BACKEND_DIR / expanded).resolve()
