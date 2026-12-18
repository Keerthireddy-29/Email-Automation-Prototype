import os, time, requests

TENANT = os.environ["MS_TENANT_ID"]
CLIENT_ID = os.environ["MS_CLIENT_ID"]
SECRET = os.environ["MS_CLIENT_SECRET"]
MAILBOX = os.environ["ACTIVE_MAILBOX"]
GRAPH = "https://graph.microsoft.com/v1.0"

_token = {"value": None, "exp": 0}

def get_token() -> str:
    if _token["value"] and time.time() < _token["exp"] - 60:
        return _token["value"]
    r = requests.post(
        f"https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/token",
        data={
            "grant_type": "client_credentials",
            "client_id": CLIENT_ID,
            "client_secret": SECRET,
            "scope": "https://graph.microsoft.com/.default",
        },
        timeout=15,
    )
    r.raise_for_status()
    j = r.json()
    _token.update(value=j["access_token"], exp=time.time() + j["expires_in"])
    return _token["value"]

def _get(url: str) -> dict:
    r = requests.get(url, headers={"Authorization": f"Bearer {get_token()}"}, timeout=20)
    r.raise_for_status()
    return r.json()

def test_connection() -> dict:
    """Use for 'Save & Test Mailbox Connection'."""
    return _get(f"{GRAPH}/users/{MAILBOX}/mailFolders/inbox?$select=displayName,totalItemCount")

def delta_sync(delta_link: str | None = None):
    """
    First call (delta_link=None): full inbox snapshot.
    Later calls: only new/changed/removed mails.
    Returns (changes, new_delta_link). Persist new_delta_link (DB or file).
    """
    url = delta_link or (
        f"{GRAPH}/users/{MAILBOX}/mailFolders/inbox/messages/delta"
        "?$select=id,subject,from,receivedDateTime,isRead,bodyPreview"
    )
    changes = []
    while url:
        data = _get(url)
        changes.extend(data.get("value", []))
        url = data.get("@odata.nextLink")
        if "@odata.deltaLink" in data:
            return changes, data["@odata.deltaLink"]
    return changes, None