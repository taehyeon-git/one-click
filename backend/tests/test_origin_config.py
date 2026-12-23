import pytest
from pydantic import ValidationError

from app.config import Settings


@pytest.mark.parametrize(
    "origin",
    [
        "http://127.0.0.1:8000",
        "http://localhost",
        "http://[::1]:8000",
        "https://play.example.com",
        "https://play.example.com:8443",
        "https://[2001:db8::1]",
        "https://xn--bcher-kva.example",
    ],
)
def test_accepts_canonical_browser_origins(origin):
    settings = Settings(_env_file=None, public_origin=origin)
    assert settings.public_origin == origin


@pytest.mark.parametrize(
    "origin",
    [
        "https://PLAY.example.com",
        "HTTPS://play.example.com",
        "https://play.example.com:443",
        "http://localhost:80",
        "https://play.example.com:",
        "https://play.example.com/",
        "https://play.example.com?",
        "https://play.example.com#",
        "https://play.example.com\\",
        "https://play.example.com\\other-host",
        "https://[2001:0db8::1]",
        "http://2130706433",
        "https://bücher.example",
        "\x00https://play.example.com",
        "https://play.example.com\x00",
        "https://play.example.com\x7f",
        "https://play.example.com\n",
        "https://play.example.com\t",
    ],
)
def test_rejects_origins_that_do_not_match_browser_serialization(origin):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, public_origin=origin)


@pytest.mark.parametrize("character", [" ", "\t", "\r", "\n", "\x00", "\x1f", "\x7f", "é"])
def test_proxy_token_rejects_whitespace_and_control_characters(character):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, internal_auth_token="a" * 32 + character)


def test_proxy_token_accepts_visible_ascii_and_unconfigured_fail_closed_default():
    token = "review-proxy-token-with-32-characters_-."
    configured = Settings(_env_file=None, internal_auth_token=token)
    unconfigured = Settings(_env_file=None, internal_auth_token="")
    assert configured.internal_auth_token.get_secret_value() == token
    assert unconfigured.internal_auth_token.get_secret_value() == ""
