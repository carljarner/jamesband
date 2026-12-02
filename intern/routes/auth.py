"""Logging in: the band password gives full access, the guest password
(substitutes) view only. See the require_login middleware in app.py."""

import os
import secrets
import unicodedata

from fastapi import APIRouter, Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from web import page

router = APIRouter()

# INTERN_PASSWORD may hold multiple comma-separated passwords, e.g.
# "bryllupsband,sommerturne2027"; any of them logs in, no per-person identity.
VALID_PASSWORDS = [p.strip() for p in os.environ["INTERN_PASSWORD"].split(",") if p.strip()]
# INTERN_GUEST_PASSWORD (optional, same format) logs substitutes in view
# only: they see every page but can't change anything.
GUEST_PASSWORDS = [p.strip() for p in os.environ.get("INTERN_GUEST_PASSWORD", "").split(",") if p.strip()]


def _password_matches(given: str, valid: str) -> bool:
    """Constant time compare that copes with æøå: compare_digest refuses
    non-ASCII str, so compare UTF-8 bytes. NFC first, because some
    keyboards type å as a + a combining ring."""
    def norm(text: str) -> bytes:
        return unicodedata.normalize("NFC", text).encode("utf-8")
    return secrets.compare_digest(norm(given), norm(valid))


@router.get("/login", response_class=HTMLResponse)
async def login_form(request: Request):
    return page(request, "login.html", {"error": None})


@router.post("/login")
async def login(request: Request, password: str = Form(...)):
    if any(_password_matches(password, valid) for valid in VALID_PASSWORDS):
        role = "band"
    elif any(_password_matches(password, valid) for valid in GUEST_PASSWORDS):
        role = "guest"
    else:
        role = None
    if role:
        request.session["authed"] = True
        request.session["role"] = role
        return RedirectResponse("/gigs", status_code=303)
    return page(request, "login.html", {"error": "Wrong password"}, status_code=401)


@router.post("/logout")
async def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/login", status_code=303)


@router.get("/")
async def home():
    return RedirectResponse("/gigs")
