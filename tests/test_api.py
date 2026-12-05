import os, tempfile
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(tempfile.mkdtemp(), "t.db")
os.environ["SECRET_KEY"] = "test-secret"

from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def auth():
    r = client.post("/api/auth/register", json={"email": "a@b.co", "password": "password123"})
    if r.status_code == 409:
        r = client.post("/api/auth/login", json={"email": "a@b.co", "password": "password123"})
    return {"Authorization": "Bearer " + r.json()["token"]}


def test_requires_login():
    assert client.get("/api/summary?month=2026-12").status_code == 401


def test_plan_spend_flow():
    h = auth()
    client.post("/api/transactions", headers=h, json={"type": "income", "amount": 1000, "category": "Salary", "date": "2026-12-01"})
    item = client.post("/api/plan", headers=h, json={"month": "2026-12", "title": "Groceries", "category": "Food", "planned": 200}).json()
    s = client.get("/api/summary?month=2026-12", headers=h).json()
    assert s["still_planned"] == 200 and s["left_after_plan"] == 800
    client.post(f"/api/plan/{item['id']}/spend", headers=h, json={"actual": 150})
    s = client.get("/api/summary?month=2026-12", headers=h).json()
    assert s["still_planned"] == 0
