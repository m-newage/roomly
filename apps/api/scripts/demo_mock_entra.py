"""DEV ONLY: run Roomly's API against a *fake* Microsoft so the whole sign-in flow can be tried without a client secret.

    ENVIRONMENT=development MS_CLIENT_SECRET=test-client-secret-not-real python -m scripts.demo_mock_entra

Everything after the browser leaves Roomly is real code (state, PKCE, code exchange, ID token signature/claims,
approval, sessions). Only login.microsoftonline.com is replaced. This proves nothing about the real tenant.
"""
import os
import sys
import time
import uuid
from urllib.parse import urlencode

import httpx
import uvicorn
from fastapi import APIRouter
from fastapi.responses import HTMLResponse, RedirectResponse

from app.core.config import settings
from app.services import oidc

if settings.environment.lower() == "production":
    sys.exit("Refusing to run the mock Microsoft in production")

from tests.test_microsoft_auth import MockMicrosoft  # noqa: E402

ms = MockMicrosoft()
oidc.transport = httpx.MockTransport(ms.handler)
PEOPLE = {  # who can "log in" on the fake Microsoft page: (object id, display name)
    "approved": (os.environ.get("DEMO_APPROVED_OID", str(uuid.uuid4())), "Asha Rao"),
    "guest": (str(uuid.uuid4()), "Guest Contractor"),  # in the directory, never approved in Roomly
}


async def fake_authorization_url(state: str, nonce: str, code_verifier: str) -> str:
    import base64, hashlib
    challenge = base64.urlsafe_b64encode(hashlib.sha256(code_verifier.encode()).digest()).rstrip(b"=").decode()
    q = dict(client_id=settings.ms_client_id, response_type="code", scope=oidc.SCOPE, state=state, nonce=nonce,
             redirect_uri=settings.ms_redirect_uri, code_challenge=challenge, code_challenge_method="S256")
    return f"{settings.app_url}/api/mock-ms/authorize?{urlencode(q)}"


oidc.authorization_url = fake_authorization_url
router = APIRouter(prefix="/api/mock-ms")


from fastapi import Request  # noqa: E402


@router.get("/authorize", include_in_schema=False)
async def authorize_page(request: Request):
    p = dict(request.query_params)
    who = p.pop("who", None)
    if who is None:
        links = "".join(f'<li><a href="?{urlencode({**p, "who": k})}">Continue as {n}</a></li>' for k, (_, n) in PEOPLE.items())
        cancel = urlencode({**p, "who": "cancel"})
        return HTMLResponse(f"<h2>Fake Microsoft sign-in (dev only)</h2><ul>{links}<li><a href='?{cancel}'>Cancel</a></li></ul>")
    cb = settings.ms_redirect_uri
    if who == "cancel":
        return RedirectResponse(f"{cb}?{urlencode({'error': 'access_denied', 'state': p['state']})}", status_code=303)
    oid, name = PEOPLE[who]
    code = ms.issue(p, oid, name=name)
    return RedirectResponse(f"{cb}?{urlencode({'code': code, 'state': p['state']})}", status_code=303)


if __name__ == "__main__":
    from app.main import app
    app.include_router(router)
    print("Approved demo identity object id:", PEOPLE["approved"][0], flush=True)
    uvicorn.run(app, host="127.0.0.1", port=8000)
