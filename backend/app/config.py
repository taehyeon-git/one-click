from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="forbid",
    )

    app_env: Literal["development", "test", "production"] = "development"
    database_path: Path = Path("var/oneclick.sqlite3")
    api_docs_enabled: bool = True
    public_origin: str = "http://127.0.0.1:8000"
    cookie_secure: bool = True
    browser_session_ttl_seconds: int = Field(default=86400, ge=60, le=604800)
    preparation_timeout_seconds: int = Field(default=60, ge=1, le=600)
    internal_auth_token: SecretStr = SecretStr("")
    vnc_password: SecretStr = SecretStr("")

    @field_validator("public_origin")
    @classmethod
    def validate_origin(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
            or any(char.isspace() for char in value)
        ):
            raise ValueError("PUBLIC_ORIGIN must be an HTTP(S) origin without a path.")
        _ = parsed.port
        return value

    @model_validator(mode="after")
    def validate_cookie_transport(self) -> Settings:
        origin = urlsplit(self.public_origin)
        if self.app_env == "production" and (origin.scheme != "https" or not self.cookie_secure):
            raise ValueError("Production requires HTTPS and secure cookies.")
        if not self.cookie_secure and (
            self.app_env == "production" or origin.hostname not in {"127.0.0.1", "localhost", "::1"}
        ):
            raise ValueError("Insecure cookies are allowed only for local loopback development.")
        token = self.internal_auth_token.get_secret_value()
        if token and (len(token) < 32 or not token.isascii()):
            raise ValueError("INTERNAL_AUTH_TOKEN must contain at least 32 ASCII characters.")
        return self

    @field_validator("database_path")
    @classmethod
    def resolve_database_path(cls, value: Path) -> Path:
        if str(value) == ":memory:":
            raise ValueError("Use a persistent SQLite file; in-memory databases are not supported.")
        expanded = value.expanduser()
        return (expanded if expanded.is_absolute() else BACKEND_DIR / expanded).resolve()
