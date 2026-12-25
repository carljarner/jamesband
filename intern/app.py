"""The intern app: logins, static files, and the route files in routes/
(one per area). Shared page helpers are in web.py; the data and what's
done with it in the modules beside this one (gigs.py, repertoire.py,
leadsheets.py, lyrics.py, gallery.py, ...)."""

import os

from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from routes import auth, gallery, gigs, leadsheets, lyrics, public, repertoire
from web import is_read_only

SESSION_SECRET = os.environ["SESSION_SECRET"]


class VersionedStaticFiles(StaticFiles):
    """Versioned requests (?v=..., web.static_url) are cached for good; the
    URL changes when a deploy changes the file. So are the web fonts, which
    the stylesheet loads without a version: a changed font gets a new file
    name. Anything else keeps the default revalidation."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if b"v=" in scope.get("query_string", b"") or path.endswith(".woff2"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


app = FastAPI()
app.mount("/static", VersionedStaticFiles(directory="static"), name="static")
for module in (auth, gigs, repertoire, leadsheets, lyrics, gallery, public):
    app.include_router(module.router)


@app.middleware("http")
async def require_login(request: Request, call_next):
    path = request.url.path
    public_path = (
        path in ("/login", "/gigs.ics")
        or path.startswith("/static/")
        or path.startswith("/public/")
    )
    if not public_path and not request.session.get("authed"):
        return RedirectResponse("/login")
    if not public_path and is_read_only(request):
        # Every change is a POST; view only logins get none of them
        # (logging out isn't a change).
        if request.method not in ("GET", "HEAD") and path != "/logout":
            return Response(content="View only login can't make changes.", status_code=403)
        # Pages that only exist to create or edit.
        parts = path.strip("/").split("/")
        if path in ("/gigs/new", "/lyrics/new"):
            return RedirectResponse("/" + parts[0])
        if len(parts) == 3 and parts[0] == "gigs" and parts[2] == "setlist":
            return RedirectResponse(f"/gigs/{parts[1]}")
    response = await call_next(request)
    if request.method not in ("GET", "HEAD"):
        # A page the browser fetched ahead (base.html's speculation rules) is
        # from before this change, and would be shown without it.
        response.headers["Clear-Site-Data"] = '"prefetchCache"'
    return response


# Added after the decorator-based middleware above so it ends up outermost in
# the stack (Starlette wraps in reverse add-order): request.session must be
# populated before require_login() reads it.
app.add_middleware(SessionMiddleware, secret_key=SESSION_SECRET)
