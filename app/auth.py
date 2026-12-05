"""Password hashing and signed login tokens using only the standard library."""
import os, hmac, hashlib, base64, json, time, secrets
from fastapi import Header, HTTPException

SECRET = os.getenv("SECRET_KEY", "dev-secret-change-me").encode()


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000).hex()
    return f"{salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    salt, digest = stored.split("$")
    return hmac.compare_digest(hash_password(password, salt).split("$")[1], digest)


def make_token(user_id: int, days: int = 7) -> str:
    payload = {"uid": user_id, "exp": int(time.time()) + days * 86400}
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode()
    sig = hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def read_token(token: str) -> int | None:
    try:
        body, sig = token.split(".")
        good = hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, good):
            return None
        payload = json.loads(base64.urlsafe_b64decode(body.encode()))
        return payload["uid"] if payload["exp"] > time.time() else None
    except Exception:
        return None


def current_user_id(authorization: str = Header(default="")) -> int:
    uid = read_token(authorization.removeprefix("Bearer ").strip())
    if uid is None:
        raise HTTPException(status_code=401, detail="Please log in again")
    return uid
