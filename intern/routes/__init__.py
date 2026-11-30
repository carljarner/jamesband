"""The app's pages and endpoints, one file per area. app.py includes each
file's router; shared helpers are in web.py.

Pages are GETs that render a template. Everything else is called by a
page's script (fetch) and answers with data (JSON) or 204 when there's
nothing to say, or a 4xx with a short plain-text message the page shows;
the page itself decides where to go next. Only logging in posts a form."""
