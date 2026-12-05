import re
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Depends, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import Base, engine, get_db
from .models import User, Transaction, PlanItem
from .auth import hash_password, verify_password, make_token, current_user_id

Base.metadata.create_all(bind=engine)
STATIC = Path(__file__).resolve().parent.parent / "static"
app = FastAPI(title="Pennywise")
app.mount("/static", StaticFiles(directory=STATIC), name="static")


# ---------- request shapes ----------
class Creds(BaseModel):
    email: str
    password: str = Field(min_length=8)

class TxIn(BaseModel):
    type: Literal["income", "expense"]
    amount: float = Field(gt=0)
    category: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=200)
    date: date

class PlanIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    title: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=60)
    planned: float = Field(gt=0)

class SpendIn(BaseModel):
    actual: float | None = Field(default=None, gt=0)


# ---------- helpers ----------
def month_range(month: str):
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        raise HTTPException(422, "Month must look like 2026-12")
    y, m = int(month[:4]), int(month[5:])
    return date(y, m, 1), (date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1))

def tx_out(t):
    return {"id": t.id, "type": t.type, "amount": t.amount, "category": t.category,
            "description": t.description, "date": t.date.isoformat()}

def plan_out(p):
    return {"id": p.id, "month": p.month, "title": p.title, "category": p.category,
            "planned": p.planned, "done": p.done, "actual": p.actual}

def month_totals(db, uid, start, end):
    rows = db.scalars(select(Transaction).where(
        Transaction.user_id == uid, Transaction.date >= start, Transaction.date < end)).all()
    income = sum(t.amount for t in rows if t.type == "income")
    expense = sum(t.amount for t in rows if t.type == "expense")
    return rows, income, expense


# ---------- auth ----------
@app.post("/api/auth/register")
def register(body: Creds, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(422, "Enter a valid email address")
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(409, "An account with this email already exists")
    user = User(email=email, password_hash=hash_password(body.password))
    db.add(user); db.commit(); db.refresh(user)
    return {"token": make_token(user.id), "email": user.email}

@app.post("/api/auth/login")
def login(body: Creds, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == body.email.strip().lower()))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Wrong email or password")
    return {"token": make_token(user.id), "email": user.email}


# ---------- transactions ----------
@app.get("/api/transactions")
def list_transactions(month: str, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    start, end = month_range(month)
    rows, _, _ = month_totals(db, uid, start, end)
    return [tx_out(t) for t in sorted(rows, key=lambda t: (t.date, t.id), reverse=True)]

@app.post("/api/transactions", status_code=201)
def add_transaction(body: TxIn, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    t = Transaction(user_id=uid, **body.model_dump())
    db.add(t); db.commit(); db.refresh(t)
    return tx_out(t)

@app.delete("/api/transactions/{tx_id}", status_code=204)
def delete_transaction(tx_id: int, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    t = db.get(Transaction, tx_id)
    if not t or t.user_id != uid:
        raise HTTPException(404, "Transaction not found")
    db.delete(t); db.commit()


# ---------- spending plan (the "list to spend") ----------
@app.get("/api/plan")
def list_plan(month: str, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    month_range(month)
    items = db.scalars(select(PlanItem).where(PlanItem.user_id == uid, PlanItem.month == month)
                       .order_by(PlanItem.done, PlanItem.id)).all()
    return [plan_out(p) for p in items]

@app.post("/api/plan", status_code=201)
def add_plan_item(body: PlanIn, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    p = PlanItem(user_id=uid, **body.model_dump())
    db.add(p); db.commit(); db.refresh(p)
    return plan_out(p)

@app.post("/api/plan/{item_id}/spend")
def spend_plan_item(item_id: int, body: SpendIn, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    """Mark a planned item as spent: records the real amount and logs an expense."""
    p = db.get(PlanItem, item_id)
    if not p or p.user_id != uid:
        raise HTTPException(404, "Plan item not found")
    if p.done:
        raise HTTPException(409, "Already marked as spent")
    p.done, p.actual = True, body.actual or p.planned
    db.add(Transaction(user_id=uid, type="expense", amount=p.actual, category=p.category,
                       description=p.title, date=date.today()))
    db.commit(); db.refresh(p)
    return plan_out(p)

@app.delete("/api/plan/{item_id}", status_code=204)
def delete_plan_item(item_id: int, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    p = db.get(PlanItem, item_id)
    if not p or p.user_id != uid:
        raise HTTPException(404, "Plan item not found")
    db.delete(p); db.commit()


# ---------- summary ----------
@app.get("/api/summary")
def summary(month: str, uid: int = Depends(current_user_id), db: Session = Depends(get_db)):
    start, end = month_range(month)
    rows, income, expense = month_totals(db, uid, start, end)
    plan = db.scalars(select(PlanItem).where(PlanItem.user_id == uid, PlanItem.month == month)).all()
    still_planned = sum(p.planned for p in plan if not p.done)
    by_cat: dict[str, float] = {}
    for t in rows:
        if t.type == "expense":
            by_cat[t.category] = by_cat.get(t.category, 0) + t.amount
    trend = []
    y, m = start.year, start.month
    for k in range(5, -1, -1):
        yy, mm = y, m - k
        while mm < 1:
            yy, mm = yy - 1, mm + 12
        s = date(yy, mm, 1)
        e = date(yy + 1, 1, 1) if mm == 12 else date(yy, mm + 1, 1)
        _, i, x = month_totals(db, uid, s, e)
        trend.append({"month": s.strftime("%Y-%m"), "income": i, "expense": x})
    return {"income": income, "expense": expense, "still_planned": still_planned,
            "left_after_plan": income - expense - still_planned,
            "by_category": sorted(by_cat.items(), key=lambda kv: -kv[1]), "trend": trend}


@app.get("/api/health")
def health():
    return {"status": "ok"}

@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")
