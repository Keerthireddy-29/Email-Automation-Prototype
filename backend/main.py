import base64
import binascii
import csv
import hashlib
import hmac
import html as html_lib
import io
import json
import os
import re
import secrets
import sqlite3
import time
import email
import imaplib
import smtplib
import threading
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from email.header import decode_header
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from email.utils import parsedate_to_datetime
from typing import List, Optional

import psycopg2
from psycopg2.extras import RealDictCursor
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

load_dotenv()

GMAIL_USER = os.getenv("GMAIL_USER", "omkeerthireddy@gmail.com")
GMAIL_APP_PASSWORD = os.getenv("GMAIL_APP_PASSWORD", "")
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/maritime_desk",
)
SQLITE_LEGACY_PATH = os.getenv("DB_PATH", "maritime_desk.db")
APP_SECRET = os.getenv("APP_SECRET") or hashlib.sha256(f"{DATABASE_URL}:{GMAIL_USER}".encode()).hexdigest()
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8000,http://127.0.0.1:8000",
    ).split(",")
    if o.strip()
]

app = FastAPI(title="Maritime Desk Real-Time Email & RFQ Engine", version="2.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def hash_password(raw_password: str, salt: Optional[str] = None) -> str:
    s = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", raw_password.encode("utf-8"), s.encode("utf-8"), 100_000).hex()
    return f"pbkdf2_sha256${s}${dk}"


def verify_password(raw_password: str, stored: str) -> bool:
    if not stored:
        return False
    if stored.startswith("pbkdf2_sha256$"):
        parts = stored.split("$", 2)
        if len(parts) != 3:
            return False
        _, salt, expected = parts
        actual = hashlib.pbkdf2_hmac("sha256", raw_password.encode("utf-8"), salt.encode("utf-8"), 100_000).hex()
        return hmac.compare_digest(actual, expected)
    return hmac.compare_digest(raw_password, stored)


def create_session_token(email_addr: str, role: str, ttl_seconds: int = 86400 * 7) -> str:
    payload = json.dumps(
        {"email": email_addr, "role": role, "jti": os.urandom(12).hex(), "exp": int(time.time()) + ttl_seconds},
        separators=(",", ":"),
    ).encode("utf-8")
    b64 = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    sig = hmac.new(APP_SECRET.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_session_token(token: str) -> Optional[dict]:
    if not token or "." not in token:
        return None
    b64, sig = token.split(".", 1)
    expected = hmac.new(APP_SECRET.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        pad = "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(b64 + pad).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return data
    except Exception:
        return None


def _is_desk_admin(cur, email_addr: str) -> bool:
    cur.execute("SELECT role FROM desk_accounts WHERE LOWER(email) = LOWER(%s) AND active = TRUE", (email_addr.strip(),))
    r = cur.fetchone()
    role_l = (r.get("role") or "").strip().lower() if r else ""
    return role_l in ("lead bunker trader", "admin", "administrator")


def _assert_record_owner(cur, table: str, record_id: str, user_email: str, label: str = "Record") -> dict:
    cur.execute(f"SELECT * FROM {table} WHERE id = %s", (record_id,))
    row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail=f"{label} not found")
    rec_owner = (row.get("owner_email") or "").strip().lower()
    if rec_owner and rec_owner != user_email.strip().lower():
        raise HTTPException(status_code=403, detail=f"Access denied: {label} belongs to another desk account.")
    if not rec_owner and user_email.strip().lower() != (GMAIL_USER or "omkeerthireddy@gmail.com").strip().lower():
        raise HTTPException(status_code=403, detail=f"Access denied: {label} belongs to another desk account.")
    return dict(row)


def require_auth(authorization: Optional[str] = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    token = authorization.split(" ", 1)[1].strip()
    claims = verify_session_token(token)
    if not claims or not claims.get("email"):
        raise HTTPException(status_code=401, detail="Session expired or invalid. Please sign in again.")
    conn = get_db()
    try:
        cur = conn.cursor()
        jti = claims.get("jti")
        if jti:
            cur.execute("SELECT 1 FROM revoked_tokens WHERE jti = %s", (jti,))
            if cur.fetchone():
                raise HTTPException(status_code=401, detail="Session ended. Please sign in again.")
        cur.execute(
            "SELECT email, active FROM desk_accounts WHERE LOWER(email) = LOWER(%s)",
            (claims["email"].strip(),),
        )
        acc = cur.fetchone()
        if not acc or not acc["active"]:
            raise HTTPException(status_code=401, detail="Account is deactivated or unauthorized.")
        claims["email"] = acc["email"]
    finally:
        conn.close()
    return claims


def log_audit(cur, actor_email: str, action: str, target_id: str = "", details: str = ""):
    cur.execute(
        """
        INSERT INTO audit_logs (actor_email, action, target_id, details, created_at)
        VALUES (%s, %s, %s, %s, %s)
        """,
        (actor_email or "system", action, target_id or "", (details or "")[:500], now_local_iso()),
    )


def get_db():
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)


def now_local_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def to_local_iso_from_utc_naive(ts: Optional[str]) -> Optional[str]:
    if not ts or not isinstance(ts, str):
        return ts
    ts_s = ts.strip()
    if not ts_s:
        return ts_s
    if ts_s.endswith("Z") or re.search(r"[+-]\d{2}:\d{2}$", ts_s):
        try:
            dt = datetime.fromisoformat(ts_s.replace("Z", "+00:00"))
            return dt.astimezone().isoformat(timespec="seconds")
        except Exception:
            return ts_s
    try:
        dt = datetime.fromisoformat(ts_s).replace(tzinfo=timezone.utc)
        return dt.astimezone().isoformat(timespec="seconds")
    except Exception:
        return ts_s


DEFAULT_INCLUDE_KEYWORDS = (
    "bunker, bunkering, vlsfo, hsfo, lsmgo, ulsfo, mgo, marine gasoil, "
    "fuel oil, bunker stem, bunker enquiry, bunker inquiry, "
    "lng, biofuel, b24, b30, bdn, bunker delivery, bunker order, "
    "credit terms, bunker invoice, marine fuel"
)
DEFAULT_EXCLUDE_KEYWORDS = (
    "unsubscribe, internship, hiring, job alert, careers, webinar, newsletter, "
    "promotional, discount offer, otp, verification code"
)
DEFAULT_EXCLUDE_SENDERS = (
    "noreply, no-reply, mailer-daemon, unstop, dare2compete, linkedin, "
    "indeed, naukri, newsletter, marketing"
)

CURRENCY_TO_USD_RATE = {
    "USD": 1.0,
    "EUR": 1.08,
    "SGD": 0.74,
    "INR": 0.012,
    "AED": 0.272,
    "GBP": 1.27,
}


def _convert_currency_amount(amount: float, from_currency: str, to_currency: str) -> float:
    source = (from_currency or "USD").strip().upper()
    target = (to_currency or "USD").strip().upper()
    if source not in CURRENCY_TO_USD_RATE or target not in CURRENCY_TO_USD_RATE:
        raise ValueError(f"Unsupported currency conversion: {source} to {target}")
    return round(float(amount) * CURRENCY_TO_USD_RATE[source] / CURRENCY_TO_USD_RATE[target], 4)


SEED_DEFAULT_PASSWORD = os.getenv("SEED_DEFAULT_PASSWORD", "ChangeMe!2026")
SEED_ACCOUNTS = [
    ("omkeerthireddy@gmail.com", SEED_DEFAULT_PASSWORD, "Om Keerthi Reddy", "Lead Bunker Trader"),
    ("bunkerdesk@maritimedesk.com", SEED_DEFAULT_PASSWORD, "Bunker Desk Ops", "Desk Trader"),
    ("trading.ops@maritimedesk.com", SEED_DEFAULT_PASSWORD, "Trading Operations", "Operations"),
    ("lakshmidurga.b@worthitcs.com", SEED_DEFAULT_PASSWORD, "Lakshmi Durga", "Desk Trader"),
]

SEED_VESSELS = [
    ("9842110", "Ocean Pioneer", "9V7120", "48,500", "Singapore", "Bulk Carrier", "Sea Horizon Maritime", "Horizon Shipmgmt"),
    ("9711042", "Blue Horizon", "3E4910", "61,200", "Panama", "Crude Oil Tanker", "Bluewater Holdings", "Pacific Marine Ops"),
    ("9654019", "Sea Falcon", "D5KM8", "34,900", "Liberia", "Container Ship", "Falcon Lines Ltd", "Seaway Technical"),
    ("9801123", "Coral Star", "9HA412", "42,100", "Malta", "Chemical Tanker", "Coral Tankers", "Med Marine Mgmt"),
    ("9598210", "Pacific Trader", "VRQM4", "55,800", "Hong Kong", "Bulk Carrier", "Pacific Freight Ltd", "Anglo Eastern"),
    ("9774311", "Eastern Glory", "9V8831", "74,300", "Singapore", "VLCC", "Eastern Ocean Carriers", "SG Fleet Mgmt"),
    ("9612098", "Silver Wave", "V7A219", "29,400", "Marshall Islands", "Product Tanker", "Silver Maritime", "Wave Shipmgmt"),
    ("9829045", "Ocean Crest", "3F9012", "51,000", "Panama", "Bulk Carrier", "Crest Shipping", "Oceanic Ops"),
    ("9745120", "Global Navigator", "D5RP2", "88,200", "Liberia", "Container Ship", "Global Ocean Logistics", "NavTech"),
    ("9883104", "Aurora Spirit", "LAXP7", "63,500", "Norway", "LNG Carrier", "Aurora Energy", "Nordic Fleet"),
    ("9691205", "Atlantic Voyager", "2IJK4", "46,700", "UK", "Ro-Ro Cargo", "Atlantic Shipping Corp", "UK Marine"),
    ("9534087", "Marine Explorer", "9HA991", "38,900", "Malta", "General Cargo", "Explorer Shipping", "EuroShip"),
    ("9790122", "Golden Ocean", "VRPN9", "91,400", "Hong Kong", "Capesize Bulk", "Golden Maritime", "HK Fleet Ops"),
    ("9856012", "Neptune Star", "9V6601", "44,800", "Singapore", "Product Tanker", "Neptune Maritime Ltd", "Neptune Tech"),
    ("9703418", "Ocean Majesty", "V7Q884", "67,900", "Marshall Islands", "Bulk Carrier", "Majesty Lines", "Majesty Mgmt"),
]

SEED_CUSTOMERS = [
    ("CUS-001", "Sea Horizon Shipping", "Rajesh Nair", "r.nair@seahorizonshipping.com", "30 Days"),
    ("CUS-002", "Seaway Marine Ltd", "David Tan", "d.tan@seawaymarine.com", "30 Days"),
    ("CUS-003", "Seastar Maritime", "Elena Petrova", "bunkers@seastarmaritime.com", "15 Days"),
    ("CUS-004", "Oceanic Marine Ltd", "Marcus Vance", "m.vance@oceanicmarine.io", "30 Days"),
    ("CUS-005", "Bluewater Shipping", "Claire Dubois", "supply@bluewatershipping.fr", "45 Days"),
    ("CUS-006", "Global Ocean Logistics", "Kenji Sato", "k.sato@globalocean.jp", "30 Days"),
    ("CUS-007", "Pacific Marine Services", "Liam OConnor", "ops@pacificmarine.sg", "Advance Payment"),
    ("CUS-008", "Atlantic Shipping Corporation", "Henrik Lindqvist", "bunkers@atlanticship.no", "30 Days"),
    ("CUS-009", "Neptune Maritime Ltd", "Arjun Mehta", "a.mehta@neptunemaritime.in", "15 Days"),
    ("CUS-010", "Eastern Ocean Carriers", "Wei Chen", "w.chen@easternocean.hk", "30 Days"),
]

SEED_PORTS = [
    ("Singapore", "Singapore"),
    ("Fujairah", "UAE"),
    ("Rotterdam", "Netherlands"),
    ("Houston", "USA"),
    ("Mumbai", "India"),
    ("Colombo", "Sri Lanka"),
    ("Dubai", "UAE"),
    ("Antwerp", "Belgium"),
    ("Jebel Ali", "UAE"),
    ("Chennai", "India"),
    ("Hong Kong", "Hong Kong"),
]

SEED_MARKET_PRICES = [
    ("Singapore", "VLSFO", 585.0),
    ("Singapore", "HSFO", 475.0),
    ("Singapore", "MGO", 715.0),
    ("Singapore", "LSMGO", 720.0),
    ("Fujairah", "VLSFO", 580.0),
    ("Fujairah", "HSFO", 468.0),
    ("Fujairah", "MGO", 730.0),
    ("Fujairah", "LSMGO", 735.0),
    ("Rotterdam", "VLSFO", 560.0),
    ("Rotterdam", "HSFO", 455.0),
    ("Rotterdam", "MGO", 695.0),
    ("Rotterdam", "LSMGO", 700.0),
    ("Houston", "VLSFO", 575.0),
    ("Houston", "HSFO", 465.0),
    ("Houston", "MGO", 710.0),
    ("Mumbai", "VLSFO", 615.0),
    ("Mumbai", "HSFO", 510.0),
    ("Mumbai", "MGO", 765.0),
    ("Colombo", "VLSFO", 605.0),
    ("Colombo", "MGO", 755.0),
    ("Dubai", "VLSFO", 588.0),
    ("Dubai", "MGO", 735.0),
    ("Antwerp", "VLSFO", 564.0),
    ("Antwerp", "MGO", 698.0),
    ("Jebel Ali", "VLSFO", 586.0),
    ("Jebel Ali", "MGO", 732.0),
    ("Chennai", "VLSFO", 620.0),
    ("Chennai", "MGO", 770.0),
]


def seed_reference_data(cur):
    for acc in SEED_ACCOUNTS:
        cur.execute(
            """
            INSERT INTO desk_accounts (email, password, full_name, role, active)
            VALUES (%s, %s, %s, %s, TRUE)
            ON CONFLICT (email) DO NOTHING
            """,
            acc,
        )

    cur.execute("SELECT COUNT(*) AS cnt FROM vessels")
    if cur.fetchone()["cnt"] == 0:
        for v in SEED_VESSELS:
            cur.execute(
                """
                INSERT INTO vessels (imo, name, call_sign, grt, flag, vessel_type, owner, manager)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (imo) DO NOTHING
                """,
                v,
            )

    cur.execute("SELECT COUNT(*) AS cnt FROM customers")
    if cur.fetchone()["cnt"] == 0:
        for c in SEED_CUSTOMERS:
            cur.execute(
                """
                INSERT INTO customers (id, name, contact_name, email, payment_term)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (name) DO NOTHING
                """,
                c,
            )

    cur.execute("SELECT COUNT(*) AS cnt FROM ports")
    if cur.fetchone()["cnt"] == 0:
        for p in SEED_PORTS:
            cur.execute(
                """
                INSERT INTO ports (name, country)
                VALUES (%s, %s)
                ON CONFLICT (name) DO NOTHING
                """,
                p,
            )
    else:
        cur.execute(
            "INSERT INTO ports (name, country) VALUES ('Hong Kong', 'Hong Kong') ON CONFLICT (name) DO NOTHING"
        )

    cur.execute("SELECT COUNT(*) AS cnt FROM market_prices")
    if cur.fetchone()["cnt"] == 0:
        now_iso = now_local_iso()
        for port_name, grade, price in SEED_MARKET_PRICES:
            mid = f"MKT-{port_name[:3].upper()}-{grade}"
            cur.execute(
                """
                INSERT INTO market_prices (id, port, fuel_grade, market_price_mt, currency, source, updated_at)
                VALUES (%s, %s, %s, %s, 'USD', 'Maritime Bunker Index', %s)
                ON CONFLICT (port, fuel_grade) DO NOTHING
                """,
                (mid, port_name, grade, price, now_iso),
            )


def migrate_legacy_sqlite(cur):
    if not os.path.exists(SQLITE_LEGACY_PATH):
        return

    cur.execute("SELECT COUNT(*) AS cnt FROM emails")
    has_emails = cur.fetchone()["cnt"] > 0
    cur.execute("SELECT COUNT(*) AS cnt FROM enquiries")
    has_enquiries = cur.fetchone()["cnt"] > 0
    cur.execute("SELECT COUNT(*) AS cnt FROM suppliers")
    has_suppliers = cur.fetchone()["cnt"] > 0
    if has_emails or has_enquiries or has_suppliers:
        return

    sconn = sqlite3.connect(SQLITE_LEGACY_PATH)
    sconn.row_factory = sqlite3.Row
    scur = sconn.cursor()
    try:
        for r in scur.execute("SELECT * FROM emails").fetchall():
            cur.execute(
                """
                INSERT INTO emails (id, sender_name, sender_email, subject, body, received_at, status, processed)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (r["id"], r["sender_name"], r["sender_email"], r["subject"], r["body"], r["received_at"], r["status"], r["processed"]),
            )
        for r in scur.execute("SELECT * FROM enquiries").fetchall():
            cur.execute(
                """
                INSERT INTO enquiries (
                    id, customer_name, contact_name, contact_email, vessel_name, imo, port,
                    delivery_location, delivery_type, eta_from, eta_to, etd, fuel_grade,
                    min_qty, max_qty, uom, currency, payment_term, remarks, status,
                    winning_supplier, cost_price_mt, selling_price_mt, source_email_id, created_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (
                    r["id"], r["customer_name"], r["contact_name"], r["contact_email"], r["vessel_name"],
                    r["imo"], r["port"], r["delivery_location"], r["delivery_type"], r["eta_from"],
                    r["eta_to"], r["etd"], r["fuel_grade"], r["min_qty"], r["max_qty"], r["uom"],
                    r["currency"], r["payment_term"], r["remarks"], r["status"], r["winning_supplier"],
                    r["cost_price_mt"], r["selling_price_mt"], r["source_email_id"], r["created_at"],
                ),
            )
        for r in scur.execute("SELECT * FROM drafts").fetchall():
            cur.execute(
                """
                INSERT INTO drafts (id, payload_json, updated_at)
                VALUES (%s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (r["id"], r["payload_json"], r["updated_at"]),
            )
        for r in scur.execute("SELECT * FROM suppliers").fetchall():
            cur.execute(
                """
                INSERT INTO suppliers (id, name, contact_person, email, fuel_grades, ports, phone, status)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (email) DO NOTHING
                """,
                (r["id"], r["name"], r["contact_person"], r["email"], r["fuel_grades"], r["ports"], r["phone"], r["status"]),
            )
        for r in scur.execute("SELECT * FROM rfqs").fetchall():
            cur.execute(
                """
                INSERT INTO rfqs (id, enquiry_id, vessel_name, imo, port, fuel_grade, min_qty, max_qty, uom, status, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (r["id"], r["enquiry_id"], r["vessel_name"], r["imo"], r["port"], r["fuel_grade"], r["min_qty"], r["max_qty"], r["uom"], r["status"], r["created_at"]),
            )
        for r in scur.execute("SELECT * FROM rfq_suppliers").fetchall():
            cur.execute(
                """
                INSERT INTO rfq_suppliers (rfq_id, supplier_name, supplier_email)
                VALUES (%s, %s, %s)
                """,
                (r["rfq_id"], r["supplier_name"], r["supplier_email"]),
            )
        for r in scur.execute("SELECT * FROM supplier_quotes").fetchall():
            cur.execute(
                """
                INSERT INTO supplier_quotes (id, rfq_id, supplier_name, supplier_email, fuel_grade, quoted_price_mt, currency, validity, raw_reply, status, received_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (r["id"], r["rfq_id"], r["supplier_name"], r["supplier_email"], r["fuel_grade"], r["quoted_price_mt"], r["currency"], r["validity"], r["raw_reply"], r["status"], r["received_at"]),
            )
        print("[DB MIGRATION] Migrated existing SQLite data into PostgreSQL.")
    finally:
        sconn.close()


def init_db():
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS desk_accounts (
                email TEXT PRIMARY KEY,
                password TEXT NOT NULL,
                full_name TEXT,
                role TEXT DEFAULT 'Trader',
                active BOOLEAN DEFAULT TRUE
            );
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS mailbox_email TEXT DEFAULT '';
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS mailbox_app_password TEXT DEFAULT '';
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS imap_host TEXT DEFAULT '';
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS smtp_host TEXT DEFAULT '';
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS smtp_port INTEGER DEFAULT 465;
            ALTER TABLE desk_accounts ADD COLUMN IF NOT EXISTS is_active_session BOOLEAN DEFAULT FALSE;

            CREATE TABLE IF NOT EXISTS vessels (
                imo TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                call_sign TEXT DEFAULT '',
                grt TEXT DEFAULT '',
                flag TEXT DEFAULT '',
                vessel_type TEXT DEFAULT '',
                owner TEXT DEFAULT '',
                manager TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS customers (
                id TEXT PRIMARY KEY,
                name TEXT UNIQUE NOT NULL,
                contact_name TEXT DEFAULT '',
                email TEXT DEFAULT '',
                payment_term TEXT DEFAULT '30 Days'
            );

            CREATE TABLE IF NOT EXISTS ports (
                name TEXT PRIMARY KEY,
                country TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS emails (
                id TEXT PRIMARY KEY,
                sender_name TEXT,
                sender_email TEXT,
                subject TEXT,
                body TEXT,
                received_at TEXT,
                status TEXT DEFAULT 'MATCHED',
                processed INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS enquiries (
                id TEXT PRIMARY KEY,
                customer_name TEXT,
                contact_name TEXT,
                contact_email TEXT,
                vessel_name TEXT,
                imo TEXT,
                port TEXT,
                delivery_location TEXT,
                delivery_type TEXT,
                eta_from TEXT,
                eta_to TEXT,
                etd TEXT,
                fuel_grade TEXT,
                min_qty DOUBLE PRECISION,
                max_qty DOUBLE PRECISION,
                uom TEXT DEFAULT 'MT',
                currency TEXT DEFAULT 'USD',
                payment_term TEXT,
                remarks TEXT,
                status TEXT DEFAULT 'CREATED',
                winning_supplier TEXT,
                cost_price_mt DOUBLE PRECISION,
                selling_price_mt DOUBLE PRECISION,
                source_email_id TEXT,
                created_at TEXT
            );

            CREATE TABLE IF NOT EXISTS drafts (
                id TEXT PRIMARY KEY,
                payload_json TEXT,
                updated_at TEXT
            );

            CREATE TABLE IF NOT EXISTS suppliers (
                id TEXT PRIMARY KEY,
                name TEXT,
                contact_person TEXT,
                email TEXT UNIQUE,
                fuel_grades TEXT,
                ports TEXT,
                phone TEXT,
                default_margin DOUBLE PRECISION DEFAULT 0,
                status TEXT DEFAULT 'Active'
            );

            CREATE TABLE IF NOT EXISTS rfqs (
                id TEXT PRIMARY KEY,
                enquiry_id TEXT,
                vessel_name TEXT,
                imo TEXT,
                port TEXT,
                fuel_grade TEXT,
                min_qty DOUBLE PRECISION,
                max_qty DOUBLE PRECISION,
                uom TEXT DEFAULT 'MT',
                status TEXT DEFAULT 'Awaiting Reply',
                created_at TEXT
            );

            CREATE TABLE IF NOT EXISTS rfq_suppliers (
                id SERIAL PRIMARY KEY,
                rfq_id TEXT,
                supplier_name TEXT,
                supplier_email TEXT
            );

            CREATE TABLE IF NOT EXISTS email_filter_rules (
                id INTEGER PRIMARY KEY DEFAULT 1,
                include_keywords TEXT NOT NULL,
                exclude_keywords TEXT NOT NULL,
                exclude_senders TEXT NOT NULL,
                updated_at TEXT
            );

            CREATE TABLE IF NOT EXISTS supplier_quotes (
                id TEXT PRIMARY KEY,
                rfq_id TEXT,
                supplier_name TEXT,
                supplier_email TEXT,
                fuel_grade TEXT,
                quoted_price_mt DOUBLE PRECISION,
                currency TEXT DEFAULT 'USD',
                validity TEXT DEFAULT '',
                terms TEXT DEFAULT '',
                grade_quotes TEXT DEFAULT '',
                raw_reply TEXT,
                margin_per_mt DOUBLE PRECISION DEFAULT 0,
                selling_price_mt DOUBLE PRECISION,
                status TEXT DEFAULT 'Reply Received',
                received_at TEXT
            );

            ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS default_margin DOUBLE PRECISION DEFAULT 0;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS margin_per_mt DOUBLE PRECISION DEFAULT 0;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS selling_price_mt DOUBLE PRECISION;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS terms TEXT DEFAULT '';
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS grade_quotes TEXT DEFAULT '';
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS offered_qty_mt DOUBLE PRECISION;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS qty_shortfall BOOLEAN DEFAULT FALSE;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS reviewed BOOLEAN DEFAULT FALSE;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS is_latest BOOLEAN DEFAULT TRUE;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS ambiguous_rfq BOOLEAN DEFAULT FALSE;
            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS attachment_summary TEXT DEFAULT '';

            ALTER TABLE emails ADD COLUMN IF NOT EXISTS content_hash TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS has_attachments BOOLEAN DEFAULT FALSE;
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS attachment_names TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS linked_enquiry_id TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS email_kind TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS email_category TEXT DEFAULT 'NEW_ENQUIRY';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS priority TEXT DEFAULT 'Normal';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS extracted_json TEXT DEFAULT '';
            ALTER TABLE emails ADD COLUMN IF NOT EXISTS duplicate_of_id TEXT DEFAULT '';

            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS enquiry_revision INTEGER DEFAULT 1;
            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS dispatch_status TEXT DEFAULT 'SENT';
            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS dispatch_error TEXT DEFAULT '';
            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS subject TEXT DEFAULT '';
            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS body TEXT DEFAULT '';
            ALTER TABLE rfqs ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE rfq_suppliers ADD COLUMN IF NOT EXISTS smtp_message_id TEXT DEFAULT '';

            ALTER TABLE supplier_quotes ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE customer_offers ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE supplier_confirmations ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE drafts ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS owner_email TEXT DEFAULT '';

            CREATE TABLE IF NOT EXISTS customer_offers (
                id TEXT PRIMARY KEY,
                enquiry_id TEXT NOT NULL,
                customer_name TEXT,
                customer_email TEXT NOT NULL,
                subject TEXT,
                body TEXT,
                cost_price_mt DOUBLE PRECISION,
                margin_per_mt DOUBLE PRECISION DEFAULT 0,
                offer_price_mt DOUBLE PRECISION,
                currency TEXT DEFAULT 'USD',
                validity TEXT DEFAULT '',
                terms TEXT DEFAULT '',
                smtp_sent BOOLEAN DEFAULT FALSE,
                sent_at TEXT
            );

            ALTER TABLE customer_offers ADD COLUMN IF NOT EXISTS smtp_message_id TEXT DEFAULT '';
            ALTER TABLE customer_offers ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'SENT';
            ALTER TABLE customer_offers ADD COLUMN IF NOT EXISTS confirmed_at TEXT DEFAULT '';
            ALTER TABLE customer_offers ADD COLUMN IF NOT EXISTS confirmation_reply TEXT DEFAULT '';

            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS offer_sent_at TEXT;
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS offer_to_email TEXT;
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS offer_validity TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS offer_terms TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS product_lines_json TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS revision INTEGER DEFAULT 1;
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS revision_note TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS revised_at TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS revised_rfq_required BOOLEAN DEFAULT FALSE;
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS confirmed_at TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS confirmation_note TEXT DEFAULT '';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS priority TEXT DEFAULT 'Normal';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS enquiry_type TEXT DEFAULT 'New Bunker Enquiry';
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS cancellation_requested BOOLEAN DEFAULT FALSE;
            ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS cancellation_note TEXT DEFAULT '';

            CREATE TABLE IF NOT EXISTS enquiry_lines (
                id SERIAL PRIMARY KEY,
                enquiry_id TEXT NOT NULL,
                line_no INTEGER DEFAULT 1,
                fuel_grade TEXT NOT NULL,
                spec TEXT DEFAULT '',
                min_qty DOUBLE PRECISION,
                max_qty DOUBLE PRECISION,
                uom TEXT DEFAULT 'MT',
                remarks TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS rfq_lines (
                id SERIAL PRIMARY KEY,
                rfq_id TEXT NOT NULL,
                enquiry_line_id INTEGER,
                fuel_grade TEXT NOT NULL,
                min_qty DOUBLE PRECISION,
                max_qty DOUBLE PRECISION,
                uom TEXT DEFAULT 'MT'
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id SERIAL PRIMARY KEY,
                actor_email TEXT NOT NULL,
                action TEXT NOT NULL,
                target_id TEXT DEFAULT '',
                details TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS market_prices (
                id TEXT PRIMARY KEY,
                port TEXT NOT NULL,
                fuel_grade TEXT NOT NULL,
                market_price_mt DOUBLE PRECISION NOT NULL,
                currency TEXT DEFAULT 'USD',
                source TEXT DEFAULT 'Maritime Bunker Index',
                updated_at TEXT,
                UNIQUE(port, fuel_grade)
            );

            CREATE TABLE IF NOT EXISTS supplier_confirmations (
                id TEXT PRIMARY KEY,
                enquiry_id TEXT NOT NULL,
                rfq_id TEXT DEFAULT '',
                supplier_name TEXT NOT NULL,
                supplier_email TEXT NOT NULL,
                fuel_grades TEXT DEFAULT '',
                subject TEXT DEFAULT '',
                body TEXT DEFAULT '',
                smtp_sent BOOLEAN DEFAULT FALSE,
                smtp_message_id TEXT DEFAULT '',
                sent_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS revoked_tokens (
                jti TEXT PRIMARY KEY,
                revoked_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_emails_status ON emails(status);
            CREATE INDEX IF NOT EXISTS idx_emails_content_hash ON emails(content_hash);
            CREATE INDEX IF NOT EXISTS idx_rfqs_enquiry_id ON rfqs(enquiry_id);
            CREATE INDEX IF NOT EXISTS idx_rfq_suppliers_lookup ON rfq_suppliers(rfq_id, supplier_email);
            CREATE INDEX IF NOT EXISTS idx_rfq_suppliers_msgid ON rfq_suppliers(smtp_message_id);
            CREATE INDEX IF NOT EXISTS idx_supplier_quotes_rfq ON supplier_quotes(rfq_id);
            CREATE INDEX IF NOT EXISTS idx_customer_offers_enq ON customer_offers(enquiry_id);
            CREATE INDEX IF NOT EXISTS idx_sup_conf_enq ON supplier_confirmations(enquiry_id);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
            """
        )
        seed_reference_data(cur)
        migrate_legacy_sqlite(cur)

        # Migrate any legacy plaintext desk passwords to PBKDF2-SHA256
        cur.execute("SELECT email, password FROM desk_accounts")
        for acc in cur.fetchall():
            pw = acc.get("password") or ""
            if pw and not pw.startswith("pbkdf2_sha256$"):
                cur.execute(
                    "UPDATE desk_accounts SET password = %s WHERE email = %s",
                    (hash_password(pw), acc["email"]),
                )

        # Normalize legacy confusing statuses into clear trading stages
        cur.execute("UPDATE enquiries SET status = 'Enquiry' WHERE status = 'CREATED'")
        cur.execute("UPDATE enquiries SET status = 'Cost & Offer Ready' WHERE status = 'QUOTED / STEM FIXED'")
        cur.execute("UPDATE enquiries SET status = 'Confirmed' WHERE status = 'Confirmed / Stem Fixed'")
        # Backfill legacy owner_email safely to primary desk owner
        primary_owner = (GMAIL_USER or "omkeerthireddy@gmail.com").strip().lower()
        for tbl in ("emails", "enquiries", "rfqs", "drafts", "customer_offers", "supplier_confirmations"):
            cur.execute(f"UPDATE {tbl} SET owner_email = %s WHERE COALESCE(owner_email, '') = ''", (primary_owner,))
        cur.execute(
            """
            UPDATE supplier_quotes sq
            SET owner_email = COALESCE(NULLIF(r.owner_email, ''), %s)
            FROM rfqs r
            WHERE sq.rfq_id = r.id AND COALESCE(sq.owner_email, '') = ''
            """,
            (primary_owner,),
        )
        cur.execute("UPDATE supplier_quotes SET owner_email = %s WHERE COALESCE(owner_email, '') = ''", (primary_owner,))
        # Unblock re-testing / re-arrival of dismissed, ignored, or deleted-enquiry emails
        cur.execute("UPDATE emails SET content_hash = '' WHERE status IN ('DISMISSED', 'IGNORED') AND COALESCE(content_hash, '') <> ''")
        cur.execute(
            """
            UPDATE emails SET content_hash = ''
            WHERE status = 'CONVERTED'
              AND COALESCE(content_hash, '') <> ''
              AND NOT EXISTS (SELECT 1 FROM enquiries e WHERE e.source_email_id = emails.id)
            """
        )

        # Backfill margin/selling_price on any previously accepted quotes from linked enquiries
        cur.execute(
            """
            UPDATE supplier_quotes sq
            SET margin_per_mt = COALESCE(e.selling_price_mt - e.cost_price_mt, 0),
                selling_price_mt = COALESCE(e.selling_price_mt, sq.quoted_price_mt)
            FROM rfqs r
            JOIN enquiries e ON e.id = r.enquiry_id
            WHERE sq.rfq_id = r.id
              AND sq.status = 'ACCEPTED'
              AND sq.selling_price_mt IS NULL
            """
        )

        # Repair unoffered acceptances saved before supplier cost was converted to enquiry currency.
        cur.execute(
            """
            SELECT e.id AS enquiry_id, e.currency AS enquiry_currency, e.offer_sent_at,
                   sq.id AS quote_id, sq.quoted_price_mt, sq.currency AS quote_currency,
                   sq.margin_per_mt, sq.selling_price_mt
            FROM supplier_quotes sq
            JOIN rfqs r ON r.id = sq.rfq_id
            JOIN enquiries e ON e.id = r.enquiry_id
            WHERE sq.status = 'ACCEPTED'
              AND e.offer_sent_at IS NULL
            ORDER BY sq.received_at ASC
            """
        )
        reconciled_enquiries = set()
        for accepted in cur.fetchall():
            quote_currency = accepted.get("quote_currency") or "USD"
            enquiry_currency = accepted.get("enquiry_currency") or "USD"
            quote_price = float(accepted.get("quoted_price_mt") or 0.0)
            margin = float(accepted.get("margin_per_mt") or 0.0)
            selling_price = accepted.get("selling_price_mt")
            converted_cost = _convert_currency_amount(quote_price, quote_currency, enquiry_currency)

            if quote_currency.strip().upper() != enquiry_currency.strip().upper() and selling_price is not None:
                previous_auto_price = quote_price + margin
                if abs(float(selling_price) - previous_auto_price) < 0.0001:
                    selling_price = round(converted_cost + margin, 4)
                    cur.execute(
                        "UPDATE supplier_quotes SET selling_price_mt = %s WHERE id = %s",
                        (selling_price, accepted["quote_id"]),
                    )

            if accepted["enquiry_id"] not in reconciled_enquiries:
                cur.execute(
                    "UPDATE enquiries SET cost_price_mt = %s, selling_price_mt = %s WHERE id = %s",
                    (converted_cost, selling_price, accepted["enquiry_id"]),
                )
                reconciled_enquiries.add(accepted["enquiry_id"])

        cur.execute("SELECT COUNT(*) AS cnt FROM email_filter_rules")
        if cur.fetchone()["cnt"] == 0:
            cur.execute(
                """
                INSERT INTO email_filter_rules (id, include_keywords, exclude_keywords, exclude_senders, updated_at)
                VALUES (1, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (DEFAULT_INCLUDE_KEYWORDS, DEFAULT_EXCLUDE_KEYWORDS, DEFAULT_EXCLUDE_SENDERS, now_local_iso()),
            )

        # Normalize existing naive UTC timestamps into local laptop timezone
        for tbl, col in [
            ("emails", "received_at"),
            ("enquiries", "created_at"),
            ("rfqs", "created_at"),
            ("supplier_quotes", "received_at"),
            ("drafts", "updated_at"),
        ]:
            cur.execute(f"SELECT id, {col} AS ts FROM {tbl} WHERE {col} IS NOT NULL")
            for row in cur.fetchall():
                ts_val = row["ts"] or ""
                if ts_val and not (ts_val.endswith("Z") or re.search(r"[+-]\d{2}:\d{2}$", ts_val)):
                    converted = to_local_iso_from_utc_naive(ts_val)
                    if converted != ts_val:
                        cur.execute(f"UPDATE {tbl} SET {col} = %s WHERE id = %s", (converted, row["id"]))

        conn.commit()
    finally:
        conn.close()


init_db()


def get_filter_rules(cur) -> dict:
    cur.execute("SELECT include_keywords, exclude_keywords, exclude_senders, updated_at FROM email_filter_rules WHERE id = 1")
    row = cur.fetchone()
    if not row:
        return {
            "include_keywords": DEFAULT_INCLUDE_KEYWORDS,
            "exclude_keywords": DEFAULT_EXCLUDE_KEYWORDS,
            "exclude_senders": DEFAULT_EXCLUDE_SENDERS,
            "updated_at": now_local_iso(),
        }
    return dict(row)


CUSTOMER_INQUIRY_PATTERN = re.compile(
    r"\b(?:bunker\s+(?:supply\s+)?inquir(?:y|ies)|fuel\s+inquir(?:y|ies)|new\s+inquir(?:y|ies)|"
    r"urgent\s+(?:fuel|bunker)\s+inquir(?:y|ies)|please\s+(?:advise|submit|provide|send)?\s*"
    r"(?:your\s+)?(?:best\s+)?quote|kindly\s+quote)\b",
    re.IGNORECASE,
)


def is_relevant_bunker_email(
    sender_email: str,
    subject: str,
    body: str,
    rules: dict,
    known_customer: bool = False,
) -> bool:
    subj_s = (subject or "").strip()
    sender_l = (sender_email or "").lower()
    full_text = f"{subj_s}\n{body or ''}"
    full_lower = full_text.lower()

    # Ignore outbound RFQ echoes and orphaned supplier RFQ replies
    if (
        re.search(r"^(?:(?:re|fw|fwd):\s*)*RFQ\s*\[RFQ-\d{4}-\d+\]", subj_s, re.IGNORECASE)
        and not CUSTOMER_INQUIRY_PATTERN.search(full_text)
        and not known_customer
    ):
        return False

    exclude_senders = [s.strip().lower() for s in (rules.get("exclude_senders") or "").split(",") if s.strip()]
    if any(es in sender_l for es in exclude_senders):
        return False

    exclude_keywords = [k.strip().lower() for k in (rules.get("exclude_keywords") or "").split(",") if k.strip()]
    if any(re.search(rf"\b{re.escape(ek)}\b", full_lower) for ek in exclude_keywords):
        return False

    include_keywords = [k.strip().lower() for k in (rules.get("include_keywords") or "").split(",") if k.strip()]
    builtin_maritime_terms = (
        "bunker", "bunkering", "vlsfo", "hsfo", "lsmgo", "ulsfo", "mgo", "lng",
        "biofuel", "b24", "b30", "bdn", "barge", "ex-pipe", "marine fuel",
        "fuel availability", "credit terms", "certificate of quality", "off-spec",
        "bunker delivery", "bunker order", "supply agreement",
    )
    has_keyword = any(re.search(rf"\b{re.escape(ik)}\b", full_lower) for ik in include_keywords) or any(
        re.search(rf"\b{re.escape(bt)}\b", full_lower) for bt in builtin_maritime_terms
    )
    has_imo_number = bool(re.search(r"\bIMO[:\s#]*\d{7}\b", full_text, re.IGNORECASE))
    return has_keyword or has_imo_number


def _extract_xlsx_text(raw_bytes: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            shared = []
            if "xl/sharedStrings.xml" in zf.namelist():
                root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
                for si in root.iter():
                    if si.tag.endswith("}t") or si.tag == "t":
                        if si.text:
                            shared.append(si.text)
            rows_text = []
            for name in sorted(zf.namelist()):
                if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"):
                    sroot = ET.fromstring(zf.read(name))
                    for row in sroot.iter():
                        if row.tag.endswith("}row") or row.tag == "row":
                            vals = []
                            for c in row:
                                ctype = c.attrib.get("t", "")
                                if ctype == "inlineStr":
                                    t_parts = [t.text for t in c.iter() if (t.tag.endswith("}t") or t.tag == "t") and t.text]
                                    if t_parts:
                                        vals.append("".join(t_parts))
                                    continue
                                vnode = next((ch for ch in c if ch.tag.endswith("}v") or ch.tag == "v"), None)
                                if vnode is not None and vnode.text is not None:
                                    if ctype == "s" and vnode.text.isdigit() and int(vnode.text) < len(shared):
                                        vals.append(shared[int(vnode.text)])
                                    else:
                                        vals.append(vnode.text)
                            if vals:
                                rows_text.append(" ".join(vals))
            return "\n".join(rows_text[:100])
    except Exception:
        return ""


def _extract_pdf_text(raw_bytes: bytes) -> str:
    """Extract readable text from PDF attachments using pypdf if installed or a lightweight stream fallback."""
    if not raw_bytes:
        return ""
    try:
        import pypdf  # type: ignore
        reader = pypdf.PdfReader(io.BytesIO(raw_bytes))
        pages = [(page.extract_text() or "").strip() for page in reader.pages[:15]]
        txt = "\n".join(p for p in pages if p)
        if txt:
            return txt[:4000]
    except Exception:
        pass
    try:
        import zlib
        chunks = []
        for m in re.finditer(rb"stream\r?\n([\s\S]*?)\r?\nendstream", raw_bytes):
            raw_stream = m.group(1)
            for data in (raw_stream,):
                try:
                    data = zlib.decompress(raw_stream)
                except Exception:
                    pass
                for tm in re.finditer(rb"\(([^()]{2,200})\)\s*Tj", data):
                    s = tm.group(1).decode("latin-1", errors="ignore").strip()
                    if s:
                        chunks.append(s)
        if chunks:
            return " ".join(chunks)[:3000]
    except Exception:
        pass
    return ""


def extract_email_content_and_attachments(msg) -> tuple[str, str, list[str]]:
    plain_body = ""
    html_body = ""
    attachment_texts = []
    attachment_names = []

    if msg.is_multipart():
        for part in msg.walk():
            content_type = (part.get_content_type() or "").lower()
            disposition = str(part.get("Content-Disposition") or "")
            filename = part.get_filename() or ""
            if content_type in ("application/pdf", "application/x-pdf") and not filename:
                filename = "attachment.pdf"
            if filename:
                attachment_names.append(filename)

            payload = part.get_payload(decode=True)
            if not payload:
                continue

            fname_l = filename.lower()
            if "attachment" in disposition.lower() or fname_l.endswith((".csv", ".xlsx", ".pdf", ".txt")):
                if fname_l.endswith(".csv") or content_type == "text/csv":
                    try:
                        reader = csv.reader(io.StringIO(payload.decode(errors="ignore")))
                        csv_lines = [" ".join(r) for r in list(reader)[:60] if any(r)]
                        if csv_lines:
                            attachment_texts.append(f"[CSV {filename}]\n" + "\n".join(csv_lines))
                    except Exception:
                        pass
                elif fname_l.endswith(".xlsx") or "spreadsheetml" in content_type:
                    xtxt = _extract_xlsx_text(payload)
                    if xtxt:
                        attachment_texts.append(f"[XLSX {filename}]\n{xtxt}")
                elif fname_l.endswith(".pdf") or content_type in ("application/pdf", "application/x-pdf"):
                    pdf_txt = _extract_pdf_text(payload)
                    if pdf_txt:
                        attachment_texts.append(f"[PDF {filename}]\n{pdf_txt}")
                elif fname_l.endswith(".txt") and not plain_body:
                    attachment_texts.append(f"[TXT {filename}]\n" + payload.decode(errors="ignore")[:2000])
                continue

            if content_type == "text/plain" and not plain_body:
                plain_body = payload.decode(errors="ignore")
            elif content_type == "text/html" and not html_body:
                raw_html = payload.decode(errors="ignore")
                raw_html = re.sub(r"<style[\s\S]*?</style>", " ", raw_html, flags=re.IGNORECASE)
                raw_html = re.sub(r"<script[\s\S]*?</script>", " ", raw_html, flags=re.IGNORECASE)
                raw_html = re.sub(r"<br\s*/?>|</p>|</div>|</tr>", "\n", raw_html, flags=re.IGNORECASE)
                text = html_lib.unescape(re.sub(r"<[^>]+>", " ", raw_html))
                html_body = re.sub(r"[ \t]+", " ", text).strip()
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            raw = payload.decode(errors="ignore")
            if (msg.get_content_type() or "").lower() == "text/html":
                raw = re.sub(r"<style[\s\S]*?</style>", " ", raw, flags=re.IGNORECASE)
                raw = re.sub(r"<script[\s\S]*?</script>", " ", raw, flags=re.IGNORECASE)
                raw = re.sub(r"<br\s*/?>|</p>|</div>|</tr>", "\n", raw, flags=re.IGNORECASE)
                plain_body = html_lib.unescape(re.sub(r"<[^>]+>", " ", raw)).strip()
            else:
                plain_body = raw

    body = plain_body or html_body
    att_text = "\n\n".join(attachment_texts)
    return body, att_text, attachment_names


def extract_email_body(msg) -> str:
    body, att_text, _ = extract_email_content_and_attachments(msg)
    return f"{body}\n\n{att_text}".strip() if att_text else body


def extract_clean_reply(body: str) -> str:
    if not body:
        return ""
    # Preserve extracted attachment blocks ([PDF ...], [XLSX ...], [CSV ...], [TXT ...]) appended after email text
    att_block = ""
    raw_msg = body
    att_m = re.search(r"(?:^|\n)\[(?:PDF|XLSX|CSV|TXT)\s+[^\]]+\][\s\S]*$", body)
    if att_m:
        att_block = body[att_m.start() :].strip()
        raw_msg = body[: att_m.start()].strip()

    lines = raw_msg.splitlines()
    kept = []
    for line in lines:
        s = line.strip()
        # Stop at Outlook / Apple Mail / Gmail quoted thread separators
        if s.startswith(">"):
            continue
        if re.match(r"^_{6,}$", s) or re.match(r"^-{5,}\s*Original Message\s*-{5,}$", s, re.IGNORECASE):
            break
        if re.match(r"^On .+wrote:\s*$", s, re.IGNORECASE):
            break
        if re.match(r"^From:\s*.+@.+", s, re.IGNORECASE):
            break
        if re.match(
            r"^(?:Get Outlook for (?:Android|iOS|Mac|Windows)|Sent from (?:my )?(?:iPhone|iPad|Galaxy|Android|Outlook|Mail for Windows|Yahoo Mail)).*$",
            s,
            re.IGNORECASE,
        ):
            continue
        kept.append(line)
    cleaned = "\n".join(kept).strip()
    # Also handle single-line HTML-flattened Outlook/Gmail replies and trailing mobile app signatures
    cleaned = re.split(
        r"\s*_{6,}\s*From:\s*|\s*-{5,}\s*Original Message\s*-{5,}|\s+On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),.+?wrote:\s*",
        cleaned,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0].strip()
    cleaned = re.sub(
        r"\s*(?:Get Outlook for (?:Android|iOS|Mac|Windows)(?:\s*<[^>]+>)?|Sent from (?:my )?(?:iPhone|iPad|Galaxy|Android|Outlook|Mail for Windows|Yahoo Mail)[^\n]*)$",
        "",
        cleaned,
        flags=re.IGNORECASE,
    ).strip()
    msg_part = cleaned or raw_msg.strip()
    if att_block:
        return f"{msg_part}\n\n{att_block}".strip() if msg_part else att_block
    return msg_part


def _normalize_currency(sym: Optional[str]) -> str:
    s = (sym or "").strip().upper().rstrip(".")
    if s in ("$", "USD", "US$"):
        return "USD"
    if s in ("€", "EUR"):
        return "EUR"
    if s in ("SGD", "S$"):
        return "SGD"
    if s in ("INR", "RS", "₹"):
        return "INR"
    if s == "AED":
        return "AED"
    return "USD"


def parse_supplier_quote_details(clean_reply: str, default_grade: str) -> dict:
    # Normalize spoken/written currency words ("dollar 200MT", "200 dollars", "euros", "rupees") before price/qty separation
    clean_reply = re.sub(r"\b(?:us\s*)?dollars?\b", "USD", clean_reply or "", flags=re.IGNORECASE)
    clean_reply = re.sub(r"\beuros?\b", "EUR", clean_reply, flags=re.IGNORECASE)
    clean_reply = re.sub(r"\brupees?\b", "INR", clean_reply, flags=re.IGNORECASE)
    clean_reply = re.sub(r"(?<!\w)Rs\.?(?!\w)|₹", "INR", clean_reply, flags=re.IGNORECASE)
    inr_amount = r"(?:\d{1,3}(?:,\d{2,3})+|\d{1,6})(?:\.\d{1,2})?"
    clean_reply = re.sub(
        rf"\bINR\s*({inr_amount})",
        lambda m: f"INR {m.group(1).replace(',', '')}",
        clean_reply,
        flags=re.IGNORECASE,
    )
    clean_reply = re.sub(
        rf"({inr_amount})\s*INR\b",
        lambda m: f"INR {m.group(1).replace(',', '')}",
        clean_reply,
        flags=re.IGNORECASE,
    )
    # Strip RFQ/IMO identifiers and dates/times before numeric price matching
    sanitized = re.sub(r"RFQ-\d{4}-[A-Z0-9]+", " ", clean_reply, flags=re.IGNORECASE)
    sanitized = re.sub(r"\bIMO[:\s#]*\d{7}\b", " ", sanitized, flags=re.IGNORECASE)
    sanitized = re.sub(
        r"\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,]+\d{2,4}\b",
        " ",
        sanitized,
        flags=re.IGNORECASE,
    )
    sanitized = re.sub(r"\b\d{1,2}:\d{2}\s*(?:am|pm)?\b", " ", sanitized, flags=re.IGNORECASE)
    # Strip incidental fee/delivery lines from generic numeric matching
    sanitized_fees_removed = re.sub(
        r"\b(?:delivery|barging|barge|port|agency|handling|overtime)\s*(?:charge|charges|fee|fees|cost)?\s*[:=\-]?\s*(?:USD|EUR|SGD|INR|AED|\$|€)?\s*\d+(?:\.\d{1,2})?",
        " ",
        sanitized,
        flags=re.IGNORECASE,
    )

    # Detect overall stated currency
    curr_m = re.search(
        r"\b(USD|EUR|SGD|INR|AED)\b|(\$|€)",
        clean_reply,
        re.IGNORECASE,
    )
    detected_currency = _normalize_currency(curr_m.group(1) or curr_m.group(2)) if curr_m else "USD"

    # Strip spec/percentage/validity digits before scanning grade or fallback prices
    sanitized_specs_removed = re.sub(r"\bISO\s*8217(?::\d{4})?\b", " ", sanitized_fees_removed, flags=re.IGNORECASE)
    sanitized_specs_removed = re.sub(r"\bRM[A-Z]\s*-?\s*\d{2,4}\b", " ", sanitized_specs_removed, flags=re.IGNORECASE)
    sanitized_specs_removed = re.sub(r"\bDM[A-Z]\b", " ", sanitized_specs_removed, flags=re.IGNORECASE)
    sanitized_specs_removed = re.sub(r"\b\d+(?:\.\d+)?\s*%", " ", sanitized_specs_removed)
    sanitized_specs_removed = re.sub(r"\b\d+(?:\.\d+)?\s*(?:cst|mm2/s)\b", " ", sanitized_specs_removed, flags=re.IGNORECASE)
    sanitized_specs_removed = re.sub(r"\b\d{1,3}\s*(?:hrs?|hours?|days?|mins?|minutes?)\b", " ", sanitized_specs_removed, flags=re.IGNORECASE)
    # Normalize "USD 565 MT" / "$565Mt" / "500$" / "565 USD/MT" to preserve price tokens while removing raw qty "150 MT"
    grade_scan_text = re.sub(
        r"\b(USD|EUR|SGD|INR|AED)\s*(\d{1,6}(?:\.\d{1,2})?)\s*MT\b",
        r"\1 \2/MT",
        sanitized_specs_removed,
        flags=re.IGNORECASE,
    )
    grade_scan_text = re.sub(
        r"(\$|€)\s*(\d{1,6}(?:\.\d{1,2})?)\s*MT\b",
        r"\1\2/MT",
        grade_scan_text,
        flags=re.IGNORECASE,
    )
    grade_scan_text = re.sub(
        r"\b(\d{1,6}(?:\.\d{1,2})?)[ \t]*(USD|EUR|SGD|INR|AED|\$|€)(?:[ \t]*/?[ \t]*MT\b)?",
        r"\2 \1/MT ",
        grade_scan_text,
        flags=re.IGNORECASE,
    )
    grade_scan_text = re.sub(
        r"(?<!/)\b(?:\d{1,5}(?:\.\d+)?\s*(?:-|to|–)\s*)?\d{1,5}(?:\.\d+)?\s*MT\b",
        " ",
        grade_scan_text,
        flags=re.IGNORECASE,
    )

    # 1. Extract grade-specific prices in any common ordering (before or after grade, multi-line or inline)
    price_pat = re.compile(
        r"(USD|EUR|SGD|INR|AED|\$|€)?\s*(\d{1,6}(?:\.\d{1,2})?)\s*(USD|EUR|SGD|INR|AED|\$|€)?",
        re.IGNORECASE,
    )
    grade_tokens = list(re.finditer(r"\b(VLSFO|HSFO|LSMGO|ULSFO|MGO)\b", grade_scan_text, re.IGNORECASE))
    grade_map = {}
    grade_curr_map = {}

    def _pick_price(fragment: str, take_last: bool = False):
        currency_tagged = []
        plain_nums = []
        for pm in price_pat.finditer(fragment):
            val = float(pm.group(2))
            cur_sym = pm.group(1) or pm.group(3)
            max_price = 1_000_000 if _normalize_currency(cur_sym) == "INR" else 10_000
            if (cur_sym and 0 < val <= max_price) or (not cur_sym and 50 <= val <= 10000):
                if cur_sym:
                    currency_tagged.append((val, cur_sym))
                else:
                    plain_nums.append((val, None))
        pool = currency_tagged if currency_tagged else plain_nums
        if not pool:
            return None
        return pool[-1] if take_last else pool[0]

    # Pass 1: same-line/clause text after grade token (stopping at clause break , ; | \n or next grade)
    for idx, tok in enumerate(grade_tokens):
        g_up = tok.group(1).upper()
        nl_pos = grade_scan_text.find("\n", tok.end())
        line_end = nl_pos if nl_pos != -1 else len(grade_scan_text)
        next_start = grade_tokens[idx + 1].start() if idx + 1 < len(grade_tokens) else len(grade_scan_text)
        after_frag = grade_scan_text[tok.end() : min(line_end, next_start)]
        clause_break = re.search(r"[,;|](?=\s|$)", after_frag)
        if clause_break:
            after_frag = after_frag[: clause_break.start()]
        picked = _pick_price(after_frag, take_last=False)
        if picked:
            grade_map[g_up] = picked[0]
            if picked[1]:
                grade_curr_map[g_up] = _normalize_currency(picked[1])

    # Pass 2: same-line/clause prefix before grade token (e.g. "USD 565/MT for VLSFO, USD 520/MT for HSFO")
    for idx, tok in enumerate(grade_tokens):
        g_up = tok.group(1).upper()
        if g_up in grade_map:
            continue
        nl_prev = grade_scan_text.rfind("\n", 0, tok.start())
        line_start = (nl_prev + 1) if nl_prev != -1 else 0
        prev_end = grade_tokens[idx - 1].end() if idx > 0 else 0
        before_frag = grade_scan_text[max(line_start, prev_end) : tok.start()]
        clause_breaks = list(re.finditer(r"[,;|](?=\s|$)", before_frag))
        if clause_breaks:
            before_frag = before_frag[clause_breaks[-1].end() :]
        picked = _pick_price(before_frag, take_last=True)
        if picked:
            grade_map[g_up] = picked[0]
            if picked[1]:
                grade_curr_map[g_up] = _normalize_currency(picked[1])

    # Pass 3: price placed on following line(s) inside the same grade section before next grade
    # Handles both compact ("VLSFO\nUSD 565/MT") and vertical key-value blocks ("VLSFO:\nQuantity: 200 MT\nPrice: USD 515/MT")
    for idx, tok in enumerate(grade_tokens):
        g_up = tok.group(1).upper()
        if g_up in grade_map:
            continue
        next_start = grade_tokens[idx + 1].start() if idx + 1 < len(grade_tokens) else len(grade_scan_text)
        nl_pos = grade_scan_text.find("\n", tok.end())
        if nl_pos != -1 and nl_pos < next_start:
            section_text = grade_scan_text[nl_pos + 1 : next_start].strip()
            if section_text and not re.search(r"\bfor\b", section_text, re.IGNORECASE):
                picked = _pick_price(section_text, take_last=False)
                if picked:
                    grade_map[g_up] = picked[0]
                    if picked[1]:
                        grade_curr_map[g_up] = _normalize_currency(picked[1])

    grade_quotes_str = ", ".join(f"{g}: {grade_curr_map.get(g, detected_currency)} {p:g}" for g, p in grade_map.items())

    # Extract offered quantity in MT (prioritize explicit offered/available labels over required/requested quantities)
    qty_scan_text = re.sub(
        r"(?:USD|EUR|SGD|INR|AED|\$|€)\s*\d{1,6}(?:\.\d{1,2})?(?:\s*/?\s*MT)?",
        " ",
        clean_reply,
        flags=re.IGNORECASE,
    )
    qty_scan_text = re.sub(
        r"\b\d{1,6}(?:\.\d{1,2})?\s*(?:USD|EUR|SGD|INR|AED|\$|€)(?:\s*/?\s*MT)?",
        " ",
        qty_scan_text,
        flags=re.IGNORECASE,
    )
    qty_no_req = re.sub(
        r"(?:\b(?:required|requested|enquiry|inquiry)\s*(?:qty|quantity)?\s*[:=\-]?\s*)(?:\d{1,5}(?:\.\d+)?\s*(?:-|to|–)\s*)?\d{1,5}(?:\.\d+)?\s*MT\b",
        " ",
        qty_scan_text,
        flags=re.IGNORECASE,
    )
    offered_qty_mt = None
    explicit_avail_m = re.search(
        r"(?:\b(?:our\s+)?(?:available|offered|can\s+supply|can\s+offer|supplying|max\s+available|offer)\s*(?:qty|quantity)?\s*[:=\-]?\s*)(?:\d{1,5}(?:\.\d+)?\s*(?:-|to|–)\s*)?(\d{1,5}(?:\.\d+)?)\s*MT\b",
        qty_scan_text,
        re.IGNORECASE,
    )
    if explicit_avail_m:
        offered_qty_mt = float(explicit_avail_m.group(1))
    else:
        qty_source = qty_no_req if re.search(r"\b\d{1,5}(?:\.\d+)?\s*MT\b", qty_no_req, re.IGNORECASE) else qty_scan_text
        qty_range_m = re.search(
            r"\b(\d{1,5}(?:\.\d+)?)\s*(?:-|to|–)\s*(\d{1,5}(?:\.\d+)?)\s*MT\b",
            qty_source,
            re.IGNORECASE,
        )
        if qty_range_m:
            offered_qty_mt = float(qty_range_m.group(2))
        else:
            qty_single_m = re.search(
                r"\b(\d{1,5}(?:\.\d+)?)\s*MT\b",
                qty_source,
                re.IGNORECASE,
            )
            if qty_single_m:
                offered_qty_mt = float(qty_single_m.group(1))

    grade_qty_map = {}
    q_grade_tokens = list(re.finditer(r"\b(VLSFO|HSFO|LSMGO|ULSFO|MGO)\b", qty_scan_text, re.IGNORECASE))
    for qidx, qtok in enumerate(q_grade_tokens):
        qg_up = qtok.group(1).upper()
        end_q = q_grade_tokens[qidx + 1].start() if qidx + 1 < len(q_grade_tokens) else len(qty_scan_text)
        frag_q = qty_scan_text[qtok.end() : end_q]
        avail_g = re.search(
            r"(?:\b(?:our\s+)?(?:available|offered|can\s+supply|can\s+offer|supplying)\s*(?:qty|quantity)?\s*[:=\-]?\s*)(?:\d{1,5}(?:\.\d+)?\s*(?:-|to|–)\s*)?(\d{1,5}(?:\.\d+)?)\s*MT\b",
            frag_q,
            re.IGNORECASE,
        )
        if avail_g:
            grade_qty_map[qg_up] = float(avail_g.group(1))
            continue
        rm = re.search(r"\b(\d{1,5}(?:\.\d+)?)\s*(?:-|to|–)\s*(\d{1,5}(?:\.\d+)?)\s*MT\b", frag_q, re.IGNORECASE)
        if rm:
            grade_qty_map[qg_up] = float(rm.group(2))
        else:
            sm = re.search(r"\b(\d{1,5}(?:\.\d+)?)\s*MT\b", frag_q, re.IGNORECASE)
            if sm:
                grade_qty_map[qg_up] = float(sm.group(1))

    # Determine primary price matching RFQ grade first, else first valid grade price
    primary_grade = (default_grade or "VLSFO").split(",")[0].strip().upper()
    quoted_price = 0.0
    if primary_grade in grade_map:
        quoted_price = grade_map[primary_grade]
    elif grade_map:
        first_g = next(iter(grade_map))
        quoted_price = grade_map[first_g]
        primary_grade = first_g
    else:
        explicit_price = re.search(
            r"(USD|EUR|SGD|INR|AED|\$|€)\s*(\d{1,6}(?:\.\d{1,2})?)|(\d{1,6}(?:\.\d{1,2})?)\s*(?:/\s*MT|PMT|per\s*MT)",
            sanitized_specs_removed,
            re.IGNORECASE,
        )
        if explicit_price:
            if explicit_price.group(1):
                detected_currency = _normalize_currency(explicit_price.group(1))
            val = float(explicit_price.group(2) or explicit_price.group(3))
            max_price = 1_000_000 if detected_currency == "INR" else 10_000
            if 0 < val <= max_price:
                quoted_price = val
        else:
            # Strip quantity mentions like "300 MT" or "250-300 MT" before standalone price fallback
            sanitized_no_qty = re.sub(
                r"\b(?:\d{1,5}(?:\.\d+)?\s*(?:-|to|–)\s*)?\d{1,5}(?:\.\d+)?\s*MT\b",
                " ",
                sanitized_specs_removed,
                flags=re.IGNORECASE,
            )
            # Only treat standalone numbers as bunker price/MT if >= 100 and <= 5000
            for m in re.finditer(r"\b(\d{3,4}(?:\.\d{1,2})?)\b", sanitized_no_qty):
                val = float(m.group(1))
                if 100 <= val <= 5000:
                    quoted_price = val
                    break

    # Extract fuel grade: if a single priced grade was matched in grade_map, always bind to that grade
    if len(grade_map) == 1:
        fuel_grade = next(iter(grade_map.keys()))
    else:
        grade_match = re.search(r"\b(VLSFO|HSFO|MGO|LSMGO|ULSFO)\b", clean_reply, re.IGNORECASE)
        fuel_grade = grade_match.group(1).upper() if grade_match else (default_grade or primary_grade)

    # Extract validity
    validity = ""
    val_match = re.search(
        r"(?:valid(?:ity)?\s*(?:till|until|for|to|upto|up to|:|-)?\s*|firm\s+(?:till|until|for)\s+)([^\n\.;|]{2,60})",
        clean_reply,
        re.IGNORECASE,
    )
    if val_match:
        validity = val_match.group(1).strip(" :,-.")
    else:
        dur_match = re.search(r"\b(\d+\s*(?:hrs?|hours?|days?)\s*validity)\b", clean_reply, re.IGNORECASE)
        if dur_match:
            validity = dur_match.group(1).strip()

    # Extract commercial / delivery terms
    terms_parts = []
    explicit_terms = re.search(r"(?:payment\s*terms?|terms?)\s*[:\-]\s*([^\n\.]{2,80})", clean_reply, re.IGNORECASE)
    if explicit_terms:
        terms_parts.append(explicit_terms.group(1).strip(" :,-."))
    for pat in [
        r"\b\d+\s*days?(?:\s*credit)?\b",
        r"\badvance\s*payment\b",
        r"\bcash\s*(?:before|on)\s*delivery\b",
        r"\b(?:CBD|COD|CIA)\b",
        r"\bsubject\s+to\s+(?:stem|availability|barge|terms)\b",
        r"\b(?:barge|ex-pipe|truck)\s*(?:included|delivery)?\b",
    ]:
        for tm in re.findall(pat, clean_reply, re.IGNORECASE):
            clean_tm = tm.strip()
            if clean_tm and not any(clean_tm.lower() in x.lower() for x in terms_parts):
                terms_parts.append(clean_tm)
    terms_str = ", ".join(terms_parts)[:180]

    return {
        "quoted_price_mt": quoted_price,
        "currency": grade_curr_map.get(primary_grade, detected_currency),
        "fuel_grade": fuel_grade,
        "grade_quotes": grade_quotes_str,
        "grade_map": grade_map,
        "grade_curr_map": grade_curr_map,
        "offered_qty_mt": offered_qty_mt,
        "grade_qty_map": grade_qty_map,
        "validity": validity[:120],
        "terms": terms_str,
    }


FREE_WEBMAIL_DOMAINS = {"gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "live.com"}


SUPPORTED_CURRENCIES = {"USD", "EUR", "SGD", "INR", "AED", "GBP"}


def _classify_customer_reply(clean_reply: str) -> str:
    txt = (clean_reply or "").strip()
    if not txt:
        return "UNCLASSIFIED"
    if re.search(
        r"\b(?:reject|rejected|decline|declined|cancel|cancelled|canceled|no\s+deal|not\s+proceeding|cannot\s+accept|can't\s+accept|unable\s+to\s+accept|unable\s+to\s+proceed|lost\s+to\s+competitor|pass\s+on\s+this)\b",
        txt,
        re.IGNORECASE,
    ):
        return "REJECTED"
    if (
        re.search(
            r"\b(?:revise|revised\s+(?:price|qty|quantity|offer)|revision|lower\s+(?:the\s+)?price|discount|too\s+high|too\s+expensive|counter[\s\-]?offer|better\s+price|can\s+you\s+(?:do|offer|match)|reduce\s+(?:the\s+)?price|review\s+(?:your\s+)?price)\b",
            txt,
            re.IGNORECASE,
        )
        or _is_quantity_or_requirement_update_email("", txt)
    ):
        return "REVISION_REQUESTED"
    if re.search(
        r"\b(?:confirm|confirmed|confirming|approve|approved|accept|accepted|agree|agreed|deal|go\s+ahead|stem\s+fixed|fixed|ok|okay|proceed|please\s+book|booked|locked)\b",
        txt,
        re.IGNORECASE,
    ):
        return "CONFIRMED"
    return "UNCLASSIFIED"


def _find_customer_offer_for_reply(
    cur,
    sender_email: str,
    subject: str,
    full_text: str,
    in_reply_to_ids: Optional[List[str]] = None,
    owner_email: Optional[str] = None,
):
    """Match a customer's reply to a dispatched Firm Bunker Offer via thread ID or ENQ reference, flagging stale offers."""
    owner_filter_e = " AND LOWER(COALESCE(e.owner_email, '')) = LOWER(%s)" if owner_email else ""
    owner_params = (owner_email,) if owner_email else ()
    if in_reply_to_ids:
        cleaned_refs = [ref.strip() for ref in in_reply_to_ids if ref and ref.strip()]
        if cleaned_refs:
            cur.execute(
                f"""
                SELECT e.*, co.id AS matched_offer_id, co.sent_at AS matched_offer_sent_at
                FROM customer_offers co
                JOIN enquiries e ON e.id = co.enquiry_id
                WHERE co.smtp_message_id <> '' AND co.smtp_message_id = ANY(%s){owner_filter_e}
                ORDER BY co.sent_at DESC
                LIMIT 1
                """,
                (cleaned_refs, *owner_params),
            )
            row = cur.fetchone()
            if row:
                cur.execute(
                    "SELECT 1 FROM customer_offers WHERE enquiry_id = %s AND sent_at > %s LIMIT 1",
                    (row["id"], row.get("matched_offer_sent_at") or ""),
                )
                row_d = dict(row)
                row_d["stale_offer"] = bool(cur.fetchone())
                return row_d

    offer_subj_m = re.search(r"(?:Firm\s+Bunker\s+Offer\s*)?\[(ENQ-\d{4}-[A-Z0-9]+)\]", f"{subject or ''}\n{full_text or ''}", re.IGNORECASE)
    if offer_subj_m:
        enq_id = offer_subj_m.group(1).upper()
        cur.execute(
            f"""
            SELECT e.*,
                   (SELECT co.id FROM customer_offers co WHERE co.enquiry_id = e.id ORDER BY co.sent_at DESC LIMIT 1) AS matched_offer_id,
                   FALSE AS stale_offer
            FROM enquiries e
            WHERE e.id = %s
              AND (e.offer_sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM customer_offers co WHERE co.enquiry_id = e.id)){owner_filter_e}
            """,
            (enq_id, *owner_params),
        )
        row = cur.fetchone()
        if row:
            return row

    enq_m = re.search(r"\b(ENQ-\d{4}-[A-Z0-9]+)\b", full_text or "", re.IGNORECASE)
    if enq_m and re.match(r"^\s*re\s*:", subject or "", re.IGNORECASE):
        enq_id = enq_m.group(1).upper()
        cur.execute(
            f"""
            SELECT e.*,
                   (SELECT co.id FROM customer_offers co WHERE co.enquiry_id = e.id ORDER BY co.sent_at DESC LIMIT 1) AS matched_offer_id,
                   FALSE AS stale_offer
            FROM enquiries e
            WHERE e.id = %s
              AND (e.offer_sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM customer_offers co WHERE co.enquiry_id = e.id))
              AND (
                  LOWER(COALESCE(e.offer_to_email, '')) = LOWER(%s)
                  OR LOWER(COALESCE(e.contact_email, '')) = LOWER(%s)
              ){owner_filter_e}
            """,
            (enq_id, sender_email, sender_email, *owner_params),
        )
        row = cur.fetchone()
        if row:
            return row

    return None


def _find_rfq_for_reply(
    cur,
    sender_email: str,
    subject: str,
    full_text: str,
    in_reply_to_ids: Optional[List[str]] = None,
    owner_email: Optional[str] = None,
) -> tuple[Optional[dict], bool]:
    # Never hijack a customer replying to our Firm Bunker Offer as a supplier quote
    if re.search(r"Firm\s+Bunker\s+Offer\s*\[ENQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE):
        return None, False

    owner_filter_r = " AND LOWER(COALESCE(r.owner_email, '')) = LOWER(%s)" if owner_email else ""
    owner_params = (owner_email,) if owner_email else ()

    # 1. Exact email-thread match via In-Reply-To / References SMTP Message-ID
    if in_reply_to_ids:
        cleaned_refs = [ref.strip() for ref in in_reply_to_ids if ref and ref.strip()]
        if cleaned_refs:
            cur.execute(
                f"""
                SELECT r.*
                FROM rfqs r
                JOIN rfq_suppliers rs ON rs.rfq_id = r.id
                WHERE rs.smtp_message_id = ANY(%s)
                  AND LOWER(rs.supplier_email) = LOWER(%s){owner_filter_r}
                ORDER BY r.created_at DESC
                LIMIT 1
                """,
                (cleaned_refs, sender_email, *owner_params),
            )
            row = cur.fetchone()
            if row:
                return row, False

    # 2. Explicit RFQ-YYYY-NNNN reference
    rfq_match = re.search(r"(RFQ-\d{4}-[A-Z0-9]+)", full_text, re.IGNORECASE)
    if rfq_match:
        rfq_ref_id = rfq_match.group(1).upper()
        cur.execute(
            f"""
            SELECT r.*
            FROM rfqs r
            JOIN rfq_suppliers rs ON rs.rfq_id = r.id
            WHERE r.id = %s
              AND LOWER(rs.supplier_email) = LOWER(%s){owner_filter_r}
            """,
            (rfq_ref_id, sender_email, *owner_params),
        )
        row = cur.fetchone()
        if row:
            return row, False
        # Fallback: supplier replied from another email/alias explicitly referencing an existing RFQ-YYYY-NNNN
        cur.execute(
            f"SELECT r.* FROM rfqs r WHERE r.id = %s{owner_filter_r} LIMIT 1",
            (rfq_ref_id, *owner_params),
        )
        row_any = cur.fetchone()
        if row_any:
            is_rfq_reply_subject = bool(
                re.match(r"^\s*(?:re|fw|fwd)\s*:\s*RFQ\s*\[RFQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE)
            )
            cur.execute(
                "SELECT 1 FROM suppliers WHERE LOWER(email) = LOWER(%s) LIMIT 1",
                (sender_email,),
            )
            sender_is_sup = bool(cur.fetchone())
            if is_rfq_reply_subject or sender_is_sup:
                return row_any, True

    # 3. Explicit ENQ-YYYY-NNNN reference: match only an RFQ sent to this supplier (prefer matching port if multi-port)
    enq_match = re.search(r"(ENQ-\d{4}-[A-Z0-9]+)", full_text, re.IGNORECASE)
    if enq_match:
        enq_id = enq_match.group(1).upper()
        cur.execute(
            f"""
            SELECT r.*
            FROM rfqs r
            JOIN rfq_suppliers rs ON rs.rfq_id = r.id
            WHERE r.enquiry_id = %s
              AND LOWER(rs.supplier_email) = LOWER(%s){owner_filter_r}
            ORDER BY r.created_at DESC
            LIMIT 10
            """,
            (enq_id, sender_email, *owner_params),
        )
        rows = cur.fetchall()
        if rows:
            for cand in rows:
                p_name = (cand.get("port") or "").strip()
                if p_name and re.search(rf"\b{re.escape(p_name)}\b", full_text or "", re.IGNORECASE):
                    return cand, False
            return rows[0], False

    # Strict matching: do not auto-attach replies lacking an RFQ/ENQ Ref ID or In-Reply-To thread
    return None, False


def _is_quantity_or_requirement_update_email(subject: str, clean_reply: str) -> bool:
    txt = f"{subject or ''}\n{clean_reply or ''}"
    return bool(
        re.search(
            r"\b(?:change|changed|update|updated|revise|revised|amend|amended|modify|modified|increase|increased|decrease|decreased|reduce|reduced|adjust|adjusted|additional|extra)\b[\s\S]{0,40}\b(?:qty|quantity|quantities|volume|stem|mt|grade|port|eta)\b"
            r"|\b(?:qty|quantity|quantities|volume|stem)\b[\s\S]{0,30}\b(?:change|changed|update|updated|revise|revised|amend|amended|increased|decreased|instead|now)\b"
            r"|\binstead\s+of\s+\d+(?:\.\d+)?\s*mt\b"
            r"|\b(?:revised|updated|amended)\s+(?:bunker\s+)?(?:enquir(?:y|ies)|inquir(?:y|ies)|requirement)\b",
            txt,
            re.IGNORECASE,
        )
    )


def _find_existing_enquiry_for_customer_email(
    cur,
    sender_email: str,
    subject: str,
    full_text: str,
    in_reply_to_ids: Optional[List[str]] = None,
    owner_email: Optional[str] = None,
    allow_cross_sender_vessel_match: bool = False,
) -> Optional[dict]:
    """Match a follow-up email from a customer to an active existing enquiry for review."""
    owner_filter = " AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)" if owner_email else ""
    owner_params = (owner_email,) if owner_email else ()

    # 1. Explicit ENQ-YYYY-XXXX reference in subject/body
    enq_m = re.search(r"\b(ENQ-\d{4}-[A-Z0-9]+)\b", full_text or "", re.IGNORECASE)
    if enq_m:
        cur.execute(
            f"SELECT * FROM enquiries WHERE id = %s{owner_filter} LIMIT 1",
            (enq_m.group(1).upper(), *owner_params),
        )
        row = cur.fetchone()
        if row:
            return dict(row)

    # 2. Thread reply to the original source enquiry email
    if in_reply_to_ids:
        cleaned_refs = [ref.strip() for ref in in_reply_to_ids if ref and ref.strip()]
        if cleaned_refs:
            cur.execute(
                f"""
                SELECT * FROM enquiries
                WHERE COALESCE(source_email_id, '') <> ''
                  AND source_email_id = ANY(%s){owner_filter}
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (cleaned_refs, *owner_params),
            )
            row = cur.fetchone()
            if row:
                return dict(row)

    imo_m = re.search(r"\bIMO[:\s#]*(\d{7})\b", full_text or "", re.IGNORECASE)
    if imo_m and (sender_email or allow_cross_sender_vessel_match):
        sender_cond = "" if allow_cross_sender_vessel_match else " AND LOWER(COALESCE(contact_email, '')) = LOWER(%s)"
        sender_args = () if allow_cross_sender_vessel_match else (sender_email,)
        cur.execute(
            f"""
            SELECT * FROM enquiries
            WHERE imo = %s{sender_cond}{owner_filter}
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (imo_m.group(1), *sender_args, *owner_params),
        )
        row = cur.fetchone()
        if row:
            return dict(row)

    if sender_email:
        cur.execute(
            f"""
            SELECT * FROM enquiries
            WHERE LOWER(COALESCE(contact_email, '')) = LOWER(%s)
              AND COALESCE(status, '') NOT IN ('Confirmed', 'Confirmed / Stem Fixed', 'Cancelled'){owner_filter}
            ORDER BY created_at DESC
            LIMIT 10
            """,
            (sender_email, *owner_params),
        )
        cand_rows = cur.fetchall()
        text_lower = (full_text or "").lower()
        for r in cand_rows:
            vname = (r.get("vessel_name") or "").strip().lower()
            if vname and vname != "tbn" and len(vname) >= 3 and re.search(rf"\b{re.escape(vname)}\b", text_lower):
                return dict(r)
        if len(cand_rows) == 1 and (
            re.match(r"^\s*re\s*:", subject or "", re.IGNORECASE)
            or _is_quantity_or_requirement_update_email(subject, full_text)
        ):
            return dict(cand_rows[0])

    if allow_cross_sender_vessel_match:
        cur.execute(
            f"""
            SELECT * FROM enquiries
            WHERE COALESCE(status, '') <> 'Cancelled'{owner_filter}
            ORDER BY created_at DESC
            LIMIT 40
            """,
            (*owner_params,),
        )
        text_lower = (full_text or "").lower()
        for r in cur.fetchall():
            vname = (r.get("vessel_name") or "").strip().lower()
            if vname and vname != "tbn" and len(vname) >= 4 and re.search(rf"\b{re.escape(vname)}\b", text_lower):
                return dict(r)

    return None


def _parse_human_date_to_iso(raw_date: str) -> str:
    txt = (raw_date or "").strip()
    if not txt:
        return ""
    if re.match(r"^\d{4}-\d{2}-\d{2}$", txt):
        return txt
    for fmt in ("%d %B %Y", "%d %b %Y", "%d-%m-%Y", "%d/%m/%Y", "%B %d, %Y", "%b %d, %Y"):
        try:
            return datetime.strptime(txt, fmt).strftime("%Y-%m-%d")
        except Exception:
            pass
    return ""


def _classify_and_extract_bunker_email(
    cur,
    subject: str,
    body: str,
    sender_name: str,
    sender_email: str,
    owner_email: Optional[str] = None,
) -> dict:
    """Classify any incoming maritime bunker email and extract structured enquiry/order fields."""
    subj_s = (subject or "").strip()
    body_s = (body or "").strip()
    full_text = f"{subj_s}\n{body_s}"
    full_lower = full_text.lower()

    # 1. Priority detection
    priority = (
        "Urgent"
        if re.search(r"\b(?:urgent|urgently|asap|immediate|immediately|emergency|critical|priority|earliest)\b", full_lower)
        else "Normal"
    )

    # 2. Category classification (ordered from most specific operational/post-offer intents to general enquiries)
    if re.search(r"\b(?:cancel|cancellation|abort\s+stem|void\s+order)\b", full_lower):
        cat, etype = "CANCELLATION_REQUEST", "Bunker Supply Cancellation Request"
        action_hint = "Flag existing order for cancellation review and confirm any cancellation fees."
    elif re.search(r"\b(?:quality\s+concern|off[\-\s]?spec|non[\-\s]?compliance|not\s+comply|certificate\s+of\s+quality|fuel\s+analysis|quality\s+dispute|sludge|water\s+content)\b", full_lower):
        cat, etype = "QUALITY_COMPLAINT", "Bunker Quality Complaint"
        priority = "Urgent"
        action_hint = "Investigate off-spec complaint urgently, retrieve BDN & Certificate of Quality, and respond."
    elif re.search(r"\b(?:invoice|final\s+invoice|bunker\s+delivery\s+note)\b", full_lower) and not re.search(r"\b(?:new\s+bunker\s+enquir|please\s+quote)\b", full_lower):
        cat, etype = "INVOICE_BDN_ENQUIRY", "Bunker Invoice & BDN Enquiry"
        action_hint = "Provide final bunker invoice and BDN copy for payment processing."
    elif re.search(r"\b(?:delivery\s+schedule|barge\s+arrival\s+time|barge\s+name|delivery\s+completion\s+time|barge\s+details)\b", full_lower) and not re.search(r"\bconfirm\s+the\s+bunker\s+supply\s+order\b", full_lower):
        cat, etype = "DELIVERY_SCHEDULE", "Bunker Delivery Schedule Enquiry"
        action_hint = "Share barge name, ETA, supplier contact details, and delivery completion window."
    elif re.search(r"\b(?:bunker\s+order\s+confirmation|pleased\s+to\s+confirm|confirm\s+(?:the\s+)?bunker\s+(?:supply\s+)?order|proceed\s+with\s+(?:the\s+)?arrangements)\b", full_lower):
        cat, etype = "ORDER_CONFIRMATION", "Bunker Order Confirmation"
        action_hint = "Convert quotation into a confirmed bunker order and arrange supplier confirmation."
    elif re.search(r"\b(?:more\s+competitive\s+offer|review\s+(?:your\s+)?pricing|best\s+revised\s+offer|updated\s+quotation|counter[\s\-]?offer|lower\s+(?:the\s+)?price|request\s+for\s+revised\s+bunker\s+offer)\b", full_lower):
        cat, etype = "QUOTATION_NEGOTIATION", "Bunker Quotation Negotiation"
        action_hint = "Review target price/margin and issue a revised quotation."
    elif re.search(r"\b(?:amendment\s+to\s+bunker\s+quantity|revised\s+requirement|original\s+requirement)\b", full_lower) or _is_quantity_or_requirement_update_email(subj_s, body_s):
        if re.search(r"\b(?:eta|etd|schedule|laycan|arrival\s+date)\b", full_lower) and not re.search(r"\b(?:qty|quantity|mt)\b[\s\S]{0,25}\b(?:revised|amend|change|increase|reduce)\b", full_lower):
            cat, etype = "ETA_AMENDMENT", "ETA / Delivery Schedule Change"
            action_hint = "Review and update vessel ETA window on enquiry and inform suppliers."
        else:
            cat, etype = "QUANTITY_AMENDMENT", "Bunker Quantity Amendment"
            action_hint = "Review and record revised quantities; send revised RFQs to suppliers if already dispatched."
    elif re.search(r"\b(?:credit\s+terms|credit\s+facilities|credit\s+period|credit\s+approval|credit\s+charges)\b", full_lower):
        cat, etype = "CREDIT_TERMS_ENQUIRY", "Bunker Credit Terms Enquiry"
        action_hint = "Share available credit period, KYC/approval requirements, and payment currency."
    elif re.search(r"\b(?:annual\s+bunker\s+supply\s+agreement|long[\-\s]?term\s+bunker\s+supply|12[\-\s]?month\s+supply\s+agreement|fleet\s+requirements)\b", full_lower):
        cat, etype = "CONTRACT_ENQUIRY", "Long-Term Bunker Supply Contract Enquiry"
        action_hint = "Prepare multi-port contract proposal with volume pricing and credit terms."
    elif re.search(r"\b(?:lng\s+marine\s+fuel|biofuel|b24|b30|alternative\s+marine\s+fuel|sustainability\s+certification)\b", full_lower):
        cat, etype = "ALTERNATIVE_FUEL_ENQUIRY", "Alternative Fuel Enquiry (LNG / Biofuel)"
        action_hint = "Confirm LNG / biofuel availability, indicative pricing, specs, and certifications."
    elif re.search(r"\b(?:availability\s+confirmation|whether\s+the\s+following\s+bunker\s+grades\s+are\s+available|confirm\s+availability)\b", full_lower):
        cat, etype = "AVAILABILITY_ENQUIRY", "Bunker Availability Enquiry"
        action_hint = "Check supplier availability at port and reply or convert to RFQ."
    else:
        cat, etype = "NEW_ENQUIRY", "New Bunker Enquiry"
        action_hint = "Create bunker enquiry and dispatch supplier RFQs."

    # 3. Extract vessels (supporting single or multiple vessels)
    vessels_found = []
    for vm in re.finditer(r"\bVessel(?:\s*Name)?\s*[:\-]\s*([A-Za-z0-9\s.'-]+?)(?=\s*(?:\(|\bIMO\b|\bPort\b|\bETA\b|\r?\n|$))", full_text, re.IGNORECASE):
        v = vm.group(1).strip(" ,.-")
        if v and v not in vessels_found:
            vessels_found.append(v)
    for vm in re.finditer(r"\b(?:MV|M\/V)\.?\s+([A-Za-z0-9\s.'-]+?)(?=\s*(?:\(|\bIMO\b|\bPort\b|\bETA\b|\bat\b|\bon\b|\r?\n|–|-|,|$))", full_text, re.IGNORECASE):
        v = f"MV {vm.group(1).strip(' ,.-')}"
        if v and not any(v.lower() == x.lower() for x in vessels_found):
            vessels_found.append(v)
    vessel_name = ", ".join(vessels_found[:5])

    imo_m = re.search(r"\bIMO[:\s#]*(\d{7})\b", full_text, re.IGNORECASE)
    imo_number = imo_m.group(1) if imo_m else ""

    # 4. Extract ports using DB ports list
    cur.execute("SELECT name FROM ports ORDER BY name ASC")
    db_ports = [r["name"] for r in cur.fetchall() if r.get("name")]
    port_hits = []
    for p in db_ports:
        pm = re.search(rf"\b{re.escape(p)}\b", full_text, re.IGNORECASE)
        if pm:
            port_hits.append((pm.start(), p))
    port_hits.sort(key=lambda x: x[0])
    ports_found = []
    for _, p in port_hits:
        if p not in ports_found:
            ports_found.append(p)
    port_str = ", ".join(ports_found)

    # 5. Extract ETA / Delivery Date
    eta_iso = ""
    eta_m = re.search(
        r"\b(?:Vessel\s*ETA|ETA|Delivery\s*Date|Supply\s*Date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b",
        full_text,
        re.IGNORECASE,
    )
    if eta_m:
        eta_iso = _parse_human_date_to_iso(eta_m.group(1))

    # 6. Extract Delivery Type, BDN, Agreed Price, Validity, Nominated Supplier
    delivery_type = "Barge"
    if re.search(r"\bex[\-\s]?pipe\b", full_lower):
        delivery_type = "Ex-Pipe"
    elif re.search(r"\btruck\b", full_lower):
        delivery_type = "Truck"

    bdn_m = re.search(r"\b(BDN-\d{4}-[A-Z0-9]+)\b", full_text, re.IGNORECASE)
    bdn_ref = bdn_m.group(1).upper() if bdn_m else ""

    price_m = re.search(r"\b(?:USD|EUR|SGD|INR|AED)\s*(\d{2,6}(?:\.\d{1,2})?)\s*/\s*MT\b", full_text, re.IGNORECASE)
    agreed_price = float(price_m.group(1)) if price_m else None

    validity_requested = bool(re.search(r"\b(?:valid(?:ity)?|offer\s+valid|quotation\s+expiry)\b", full_lower))
    nom_m = re.search(r"(?:nominate|nominated\s+supplier|preferred\s+supplier)\s*[:\-]?\s*([A-Za-z0-9\s.&'-]{3,60})", full_text, re.IGNORECASE)
    nominated_supplier = nom_m.group(1).strip(" ,.\n") if nom_m else ""

    # 7. Extract Fuel Grades & Quantities (for Quantity Amendment, prefer Revised requirement section)
    qty_source_text = full_text
    rev_sec = re.search(r"Revised\s+requirement\s*[:\-]?([\s\S]+?)(?:\bPort\b|\bETA\b|\bPlease\b|$)", full_text, re.IGNORECASE)
    if rev_sec:
        qty_source_text = rev_sec.group(1)

    grade_pat = re.compile(r"\b(VLSFO|HSFO|LSMGO|ULSFO|MGO|LNG|B24|B30)\b", re.IGNORECASE)
    g_tokens = list(grade_pat.finditer(qty_source_text))
    products = []
    seen_g = set()
    for idx, tok in enumerate(g_tokens):
        g_up = tok.group(1).upper()
        if g_up in seen_g:
            continue
        seen_g.add(g_up)
        end_pos = g_tokens[idx + 1].start() if idx + 1 < len(g_tokens) else len(qty_source_text)
        nl_pos = qty_source_text.find("\n", tok.end())
        slice_end = min(end_pos, nl_pos if nl_pos != -1 else end_pos)
        frag_after = qty_source_text[tok.end() : slice_end]
        nl_prev = qty_source_text.rfind("\n", 0, tok.start())
        prev_end = g_tokens[idx - 1].end() if idx > 0 else 0
        frag_before = qty_source_text[max(prev_end, (nl_prev + 1) if nl_prev != -1 else 0) : tok.start()]

        qty_val = None
        for frag in (frag_after, frag_before):
            rm = re.search(r"(\d[\d,]*(?:\.\d+)?)\s*(?:-|to|–)\s*(\d[\d,]*(?:\.\d+)?)\s*MT\b", frag, re.IGNORECASE)
            if rm:
                qty_val = float(rm.group(2).replace(",", ""))
                break
            sm = re.search(r"(\d[\d,]*(?:\.\d+)?)\s*MT\b", frag, re.IGNORECASE)
            if sm:
                qty_val = float(sm.group(1).replace(",", ""))
                break
        if qty_val is None:
            gen_m = re.search(r"(?:Quantity|Qty)\s*[:\-]\s*(\d[\d,]*(?:\.\d+)?)\s*MT\b", qty_source_text, re.IGNORECASE)
            if gen_m and len(g_tokens) == 1:
                qty_val = float(gen_m.group(1).replace(",", ""))
        products.append({"grade": g_up, "quantity": qty_val, "unit": "MT"})

    # 8. Customer name lookup
    cur.execute("SELECT name, email FROM customers")
    cust_rows = cur.fetchall()
    customer_name = sender_name or sender_email or ""
    for cr in cust_rows:
        if (cr.get("email") or "").strip().lower() == (sender_email or "").strip().lower() or (
            cr.get("name") and cr["name"].lower() in full_lower
        ):
            customer_name = cr["name"]
            break

    # 9. Missing fields detection
    missing_fields = []
    if not vessel_name:
        missing_fields.append("Vessel")
    if not imo_number and cat in ("NEW_ENQUIRY", "AVAILABILITY_ENQUIRY", "ALTERNATIVE_FUEL_ENQUIRY"):
        missing_fields.append("IMO")
    if not port_str and cat not in ("CREDIT_TERMS_ENQUIRY",):
        missing_fields.append("Port")
    if (not products or any(p["quantity"] is None for p in products)) and cat in ("NEW_ENQUIRY", "AVAILABILITY_ENQUIRY", "QUANTITY_AMENDMENT"):
        missing_fields.append("Quantity")

    # 10. Duplicate enquiry detection for new enquiries
    duplicate_of_id = ""
    if cat in ("NEW_ENQUIRY", "AVAILABILITY_ENQUIRY") and (vessel_name or imo_number):
        owner_filter = " AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)" if owner_email else ""
        owner_params = (owner_email,) if owner_email else ()
        cur.execute(
            f"""
            SELECT id, vessel_name, imo, port, fuel_grade
            FROM enquiries
            WHERE COALESCE(status, '') <> 'Cancelled'{owner_filter}
            ORDER BY created_at DESC
            LIMIT 50
            """,
            (*owner_params,),
        )
        req_grades_set = {p["grade"] for p in products}
        req_ports_set = {p.lower() for p in ports_found}
        for er in cur.fetchall():
            same_imo = bool(imo_number and (er.get("imo") or "").strip() == imo_number)
            ev_l = (er.get("vessel_name") or "").strip().lower()
            same_vessel = bool(ev_l and vessel_name and ev_l in vessel_name.lower())
            if not (same_imo or same_vessel):
                continue
            ep_set = {p.strip().lower() for p in (er.get("port") or "").split(",") if p.strip()}
            eg_set = {g.strip().upper() for g in (er.get("fuel_grade") or "").split(",") if g.strip()}
            port_overlap = not req_ports_set or not ep_set or bool(req_ports_set & ep_set)
            grade_overlap = not req_grades_set or not eg_set or bool(req_grades_set & eg_set)
            if port_overlap and grade_overlap:
                duplicate_of_id = er["id"]
                break

    return {
        "enquiry_type": etype,
        "email_category": cat,
        "priority": priority,
        "customer": customer_name,
        "vessel_name": vessel_name,
        "vessels": vessels_found,
        "imo_number": imo_number,
        "port": port_str,
        "ports": ports_found,
        "eta": eta_iso,
        "delivery_type": delivery_type,
        "products": products,
        "bdn_ref": bdn_ref,
        "agreed_price": agreed_price,
        "validity_requested": validity_requested,
        "nominated_supplier": nominated_supplier,
        "missing_fields": missing_fields,
        "duplicate_of_enquiry_id": duplicate_of_id,
        "action_hint": action_hint,
        "status": "New Enquiry" if cat == "NEW_ENQUIRY" else etype,
    }


def _compute_email_content_hash(sender_email: str, subject: str, body: str) -> str:
    norm = f"{(sender_email or '').strip().lower()}|{(subject or '').strip().lower()}|{re.sub(r'\\s+', ' ', (body or '').strip().lower())}"
    return hashlib.sha256(norm.encode("utf-8", errors="ignore")).hexdigest()


def parse_and_route_incoming_email(
    msg_id: str,
    sender_name: str,
    sender_email: str,
    subject: str,
    body: str,
    received_at: Optional[str] = None,
    in_reply_to_ids: Optional[List[str]] = None,
    attachment_names: Optional[List[str]] = None,
    owner_email: Optional[str] = None,
) -> str:
    conn = get_db()
    try:
        cur = conn.cursor()
        scope_owner = (owner_email or "").strip().lower()

        cur.execute("SELECT id FROM emails WHERE id = %s", (msg_id,))
        if cur.fetchone():
            return "duplicate"

        content_hash = _compute_email_content_hash(sender_email, subject, body)
        if content_hash:
            hash_owner_sql = " AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)" if scope_owner else ""
            hash_params = (content_hash, scope_owner) if scope_owner else (content_hash,)
            cur.execute(
                f"""
                SELECT id FROM emails
                WHERE content_hash = %s
                  AND status NOT IN ('DISMISSED', 'IGNORED')
                  AND NOT (
                      status = 'CONVERTED'
                      AND NOT EXISTS (SELECT 1 FROM enquiries e WHERE e.source_email_id = emails.id)
                  ){hash_owner_sql}
                LIMIT 1
                """,
                hash_params,
            )
            if cur.fetchone():
                return "duplicate"

        now_iso = received_at or now_local_iso()
        full_text = f"{subject}\n{body}"
        att_list = attachment_names or []
        has_attachments = len(att_list) > 0
        att_names_str = ", ".join(att_list)[:300]
        pdf_atts = [a for a in att_list if a.lower().endswith(".pdf")]
        has_extracted_pdf = bool(re.search(r"\[PDF\s+[^\]]+\]", body or ""))
        att_summary = (
            f"PDF attachment requires manual review: {', '.join(pdf_atts)}"
            if pdf_atts and not has_extracted_pdf
            else (f"Extracted attachments: {att_names_str}" if att_list else "")
        )

        # Ignore our own literal outbound RFQ dispatch echoes so example prices are never parsed as quotes
        active_mb = get_active_desk_email(cur)
        own_mailboxes = {GMAIL_USER.strip().lower()}
        if active_mb:
            own_mb_cfg = get_mailbox_config(cur, active_mb)
            if own_mb_cfg.get("mailbox_email"):
                own_mailboxes.add(own_mb_cfg["mailbox_email"].strip().lower())
        if (
            (
                re.match(r"^\s*RFQ\s*\[RFQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE)
                or re.match(r"^\s*Firm\s+Bunker\s+Offer\s*\[ENQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE)
            )
            and (sender_email or "").strip().lower() in own_mailboxes
        ):
            return "ignored"

        # 0. Check if this is a Customer Reply to a sent Firm Bunker Offer (confirm, reject, revise, or stale offer)
        matched_offer_enq = _find_customer_offer_for_reply(cur, sender_email, subject, full_text, in_reply_to_ids, scope_owner or None)
        if matched_offer_enq:
            clean_reply = extract_clean_reply(body)
            enq_id = matched_offer_enq["id"]
            record_owner = scope_owner or (matched_offer_enq.get("owner_email") or active_mb or GMAIL_USER).strip().lower()
            offer_id = matched_offer_enq.get("matched_offer_id")
            if matched_offer_enq.get("stale_offer"):
                cur.execute(
                    """
                    INSERT INTO emails (
                        id, sender_name, sender_email, subject, body, received_at, status, processed,
                        content_hash, has_attachments, attachment_names, owner_email
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, 'CUSTOMER_STALE_REPLY', 1, %s, %s, %s, %s)
                    """,
                    (msg_id, sender_name, sender_email, subject, clean_reply, now_iso, content_hash, has_attachments, att_names_str, record_owner),
                )
                log_audit(cur, record_owner, "CUSTOMER_STALE_OFFER_IGNORED", enq_id, f"from={sender_email}; stale_offer={offer_id or ''}")
                conn.commit()
                return "customer_stale_reply"

            intent = _classify_customer_reply(clean_reply)
            if intent == "CONFIRMED":
                cur.execute(
                    """
                    UPDATE enquiries
                    SET status = 'Confirmed',
                        confirmed_at = %s,
                        confirmation_note = %s
                    WHERE id = %s
                    """,
                    (now_iso, clean_reply[:1500], enq_id),
                )
                if offer_id:
                    cur.execute(
                        """
                        UPDATE customer_offers
                        SET status = 'CONFIRMED',
                            confirmed_at = %s,
                            confirmation_reply = %s
                        WHERE id = %s
                        """,
                        (now_iso, clean_reply[:1500], offer_id),
                    )
                email_status = "CUSTOMER_CONFIRMATION"
                audit_act = "CUSTOMER_CONFIRMED"
                ret_code = "customer_confirmation"
            elif intent == "REJECTED":
                cur.execute(
                    "UPDATE enquiries SET status = 'Offer Rejected', confirmation_note = %s WHERE id = %s AND COALESCE(confirmed_at, '') = ''",
                    (clean_reply[:1500], enq_id),
                )
                if offer_id:
                    cur.execute(
                        "UPDATE customer_offers SET status = 'REJECTED', confirmation_reply = %s WHERE id = %s",
                        (clean_reply[:1500], offer_id),
                    )
                email_status = "CUSTOMER_REJECTION"
                audit_act = "CUSTOMER_REJECTED"
                ret_code = "customer_rejection"
            elif intent == "REVISION_REQUESTED":
                cur.execute(
                    "UPDATE enquiries SET status = 'Revision Requested', confirmation_note = %s WHERE id = %s AND COALESCE(confirmed_at, '') = ''",
                    (clean_reply[:1500], enq_id),
                )
                if offer_id:
                    cur.execute(
                        "UPDATE customer_offers SET status = 'REVISION_REQUESTED', confirmation_reply = %s WHERE id = %s",
                        (clean_reply[:1500], offer_id),
                    )
                email_status = "CUSTOMER_REVISION_REQUEST"
                audit_act = "CUSTOMER_REVISION_REQUESTED"
                ret_code = "customer_revision_request"
            else:
                email_status = "CUSTOMER_REPLY_REVIEW"
                audit_act = "CUSTOMER_REPLY_UNCLASSIFIED"
                ret_code = "customer_reply_unclassified"

            cur.execute(
                """
                INSERT INTO emails (
                    id, sender_name, sender_email, subject, body, received_at, status, processed,
                    content_hash, has_attachments, attachment_names, owner_email, linked_enquiry_id, email_kind
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s, %s)
                """,
                (
                    msg_id,
                    sender_name,
                    sender_email,
                    subject,
                    clean_reply,
                    now_iso,
                    email_status,
                    content_hash,
                    has_attachments,
                    att_names_str,
                    record_owner,
                    enq_id,
                    "ENQUIRY_REVISION" if intent == "REVISION_REQUESTED" else email_status,
                ),
            )
            log_audit(cur, record_owner, audit_act, enq_id, f"from={sender_email}; offer={offer_id or ''}")
            conn.commit()
            print(f"[{email_status}] {sender_email} -> {enq_id}")
            return ret_code

        clean_reply = extract_clean_reply(body)
        cur.execute(
            """
            SELECT 1 FROM customers WHERE LOWER(email) = LOWER(%s) AND COALESCE(email, '') <> ''
            UNION ALL
            SELECT 1 FROM enquiries
            WHERE LOWER(contact_email) = LOWER(%s)
              AND COALESCE(contact_email, '') <> ''
              AND (%s = '' OR LOWER(COALESCE(owner_email, '')) = LOWER(%s))
            LIMIT 1
            """,
            (sender_email, sender_email, scope_owner, scope_owner),
        )
        is_known_customer = bool(cur.fetchone())

        is_reply_subj = bool(re.match(r"^\s*re\s*:", subject or "", re.IGNORECASE))
        is_fwd_subj = bool(re.match(r"^\s*(?:fw|fwd)\s*:", subject or "", re.IGNORECASE))
        is_firm_offer_reply = bool(re.search(r"Firm\s+Bunker\s+Offer\s*\[ENQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE))
        is_explicit_rfq_reply_subj = bool(
            re.match(r"^\s*(?:re|fw|fwd)\s*:\s*RFQ\s*\[RFQ-\d{4}-[A-Z0-9]+\]", subject or "", re.IGNORECASE)
        )
        has_explicit_rfq_id = bool(re.search(r"RFQ-\d{4}-[A-Z0-9]+", full_text or "", re.IGNORECASE))

        # 1. Check if this is a Supplier Reply matched by Ref ID (RFQ/ENQ) or In-Reply-To thread.
        # Do NOT skip matching when sender also appears in customer records if the reply targets an RFQ thread/ID.
        rfq_row, is_ambiguous = _find_rfq_for_reply(
            cur, sender_email, subject, full_text, in_reply_to_ids, scope_owner or None
        )
        if (
            rfq_row
            and is_known_customer
            and not has_explicit_rfq_id
            and not in_reply_to_ids
            and _is_quantity_or_requirement_update_email(subject, clean_reply)
        ):
            rfq_row, is_ambiguous = None, False

        subj_grade_m = re.search(r"\b(VLSFO|HSFO|LSMGO|ULSFO|MGO)\b", subject or "", re.IGNORECASE)
        default_parse_grade = (
            rfq_row["fuel_grade"]
            if rfq_row
            else (subj_grade_m.group(1).upper() if subj_grade_m else "VLSFO")
        )
        parsed = parse_supplier_quote_details(clean_reply, default_parse_grade)

        is_known_supplier = False
        if not rfq_row and sender_email:
            cur.execute(
                """
                SELECT 1 FROM suppliers WHERE LOWER(email) = LOWER(%s)
                UNION ALL
                SELECT 1 FROM rfq_suppliers WHERE LOWER(supplier_email) = LOWER(%s)
                LIMIT 1
                """,
                (sender_email, sender_email),
            )
            is_known_supplier = bool(cur.fetchone())

        inquiry_text = f"{subject or ''}\n{clean_reply}"
        is_inquiry_like = bool(
            (is_fwd_subj and not is_explicit_rfq_reply_subj)
            or CUSTOMER_INQUIRY_PATTERN.search(inquiry_text)
            or (not is_reply_subj and re.search(r"\b(?:inquir(?:y|ies)|enquir(?:y|ies))\b", inquiry_text, re.IGNORECASE))
        )
        unlinked_supplier_reply = bool(
            not rfq_row
            and not is_firm_offer_reply
            and not is_inquiry_like
            and (
                (is_explicit_rfq_reply_subj and (is_known_supplier or parsed["quoted_price_mt"] > 0 or bool(pdf_atts)))
                or (
                    not is_known_customer
                    and is_known_supplier
                    and (is_reply_subj or parsed["quoted_price_mt"] > 0 or bool(pdf_atts))
                )
            )
        )

        if rfq_row or unlinked_supplier_reply:
            target_rfq_id = rfq_row["id"] if rfq_row else ""
            record_owner = scope_owner or ((rfq_row.get("owner_email") if rfq_row else "") or active_mb or GMAIL_USER).strip().lower()
            is_withdrawal = bool(
                re.search(
                    r"\b(?:withdraw|withdrawn|withdrawing|unable\s+to\s+supply|cannot\s+supply|regret\s+to\s+inform|no\s+longer\s+valid|out\s+of\s+stock|no\s+stock)\b",
                    clean_reply,
                    re.IGNORECASE,
                )
            )
            flag_ambiguous = bool(is_ambiguous or unlinked_supplier_reply or is_withdrawal)
            base_ts = int(time.time() * 1000)

            # Determine required min_qty and expected grades from linked enquiry product_lines or RFQ
            grade_min_qty = {}
            expected_grades = set()
            if rfq_row:
                for rg in _split_csv_tokens(rfq_row.get("fuel_grade")):
                    expected_grades.add(rg.upper())
            if rfq_row and rfq_row.get("enquiry_id"):
                cur.execute("SELECT min_qty, product_lines_json FROM enquiries WHERE id = %s", (rfq_row["enquiry_id"],))
                enq_q = cur.fetchone()
                if enq_q and enq_q.get("product_lines_json"):
                    try:
                        for pl in json.loads(enq_q["product_lines_json"]):
                            pg = (pl.get("product") or "").strip().upper()
                            if pg:
                                expected_grades.add(pg)
                                if pl.get("min_qty"):
                                    grade_min_qty[pg] = float(pl["min_qty"])
                    except Exception:
                        pass

            # Handle supplier withdrawal of previously accepted quote safely
            if is_withdrawal and target_rfq_id:
                cur.execute(
                    """
                    UPDATE supplier_quotes
                    SET status = 'Withdrawn'
                    WHERE rfq_id = %s
                      AND LOWER(supplier_email) = LOWER(%s)
                      AND status = 'ACCEPTED'
                    """,
                    (target_rfq_id, sender_email),
                )
                if cur.rowcount > 0 and rfq_row and rfq_row.get("enquiry_id"):
                    _reconcile_enquiry_after_rfq_or_quote_change(cur, rfq_row["enquiry_id"])

            offered_qty = parsed.get("offered_qty_mt")
            grade_qty_map = parsed.get("grade_qty_map") or {}
            grade_map = parsed.get("grade_map") or {}
            grade_curr_map = parsed.get("grade_curr_map") or {}
            if len(grade_map) > 1:
                quote_entries = [
                    (g, p, grade_curr_map.get(g, parsed["currency"]), f"QT-{base_ts}-{g}")
                    for g, p in grade_map.items()
                ]
            else:
                quote_entries = [
                    (parsed["fuel_grade"], parsed["quoted_price_mt"], parsed["currency"], f"QT-{base_ts}")
                ]

            last_ver = 1
            for q_grade, q_price, q_curr, quote_id in quote_entries:
                q_grade_clean = q_grade.split(",")[0].strip().upper()
                q_offered_qty = grade_qty_map.get(q_grade.upper(), offered_qty)
                req_min = grade_min_qty.get(q_grade.upper()) or (float(rfq_row.get("min_qty") or 0) if rfq_row else 0.0)
                has_shortfall = bool(q_offered_qty is not None and req_min > 0 and q_offered_qty < req_min)
                wrong_grade = bool(expected_grades and q_grade_clean and q_grade_clean not in expected_grades)
                entry_ambiguous = bool(flag_ambiguous or float(q_price or 0) <= 0 or wrong_grade)
                entry_status = "Withdrawn" if is_withdrawal else "Reply Received"
                entry_att_summary = att_summary
                if wrong_grade and not is_withdrawal:
                    note = f"Grade mismatch: replied {q_grade_clean}, RFQ asked {', '.join(sorted(expected_grades))}"
                    entry_att_summary = f"{att_summary}; {note}".strip("; ")

                # Version tracking per (rfq_id, supplier_email, fuel_grade)
                prev_ver = 0
                if target_rfq_id:
                    cur.execute(
                        """
                        SELECT COALESCE(MAX(version), 0) AS max_ver
                        FROM supplier_quotes
                        WHERE rfq_id = %s
                          AND LOWER(supplier_email) = LOWER(%s)
                          AND UPPER(SPLIT_PART(COALESCE(fuel_grade, ''), ',', 1)) = UPPER(%s)
                        """,
                        (target_rfq_id, sender_email, q_grade.split(",")[0].strip()),
                    )
                    prev_ver = int(cur.fetchone()["max_ver"] or 0)
                next_ver = prev_ver + 1
                last_ver = next_ver
                if prev_ver > 0 and target_rfq_id:
                    cur.execute(
                        """
                        UPDATE supplier_quotes
                        SET is_latest = FALSE
                        WHERE rfq_id = %s
                          AND LOWER(supplier_email) = LOWER(%s)
                          AND UPPER(SPLIT_PART(COALESCE(fuel_grade, ''), ',', 1)) = UPPER(%s)
                        """,
                        (target_rfq_id, sender_email, q_grade.split(",")[0].strip()),
                    )

                cur.execute(
                    """
                    INSERT INTO supplier_quotes (
                        id, rfq_id, supplier_name, supplier_email, fuel_grade, quoted_price_mt,
                        currency, validity, terms, grade_quotes, offered_qty_mt, qty_shortfall,
                        version, is_latest, ambiguous_rfq, attachment_summary,
                        raw_reply, status, received_at, owner_email
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        quote_id,
                        target_rfq_id,
                        sender_name or sender_email,
                        sender_email,
                        q_grade,
                        q_price,
                        q_curr or "USD",
                        parsed["validity"],
                        parsed["terms"],
                        parsed["grade_quotes"],
                        q_offered_qty,
                        has_shortfall,
                        next_ver,
                        entry_ambiguous,
                        entry_att_summary,
                        clean_reply[:2500],
                        entry_status,
                        now_iso,
                        record_owner,
                    ),
                )

            if rfq_row:
                _reconcile_rfq_quote_coverage(cur, rfq_row["id"])
                if rfq_row.get("enquiry_id"):
                    cur.execute(
                        """
                        UPDATE enquiries
                        SET status = 'Quotes Received'
                        WHERE id = %s AND status IN ('Enquiry', 'CREATED', 'RFQ Sent')
                        """,
                        (rfq_row["enquiry_id"],),
                    )
            cur.execute(
                """
                INSERT INTO emails (
                    id, sender_name, sender_email, subject, body, received_at, status, processed,
                    content_hash, has_attachments, attachment_names, owner_email
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'SUPPLIER_QUOTE', 1, %s, %s, %s, %s)
                """,
                (msg_id, sender_name, sender_email, subject, clean_reply, now_iso, content_hash, has_attachments, att_names_str, record_owner),
            )
            audit_action = "SUPPLIER_QUOTE_PARSED" if target_rfq_id else "QUOTE_MISSING_REF_NEEDS_REVIEW"
            log_audit(cur, record_owner, audit_action, target_rfq_id or "UNASSIGNED", f"from={sender_email}; v{last_ver} {parsed['currency']} {parsed['quoted_price_mt']}")
            conn.commit()
            print(f"[AUTO-QUOTE] Reply from {sender_email} -> {target_rfq_id or 'NEEDS_REVIEW (no Ref ID)'} @ {parsed['currency']} {parsed['quoted_price_mt']}/MT")
            return "supplier_quote"

        # 2. Classify and route all bunker enquiry / operations / post-offer customer emails
        rules = get_filter_rules(cur)
        extracted_meta = _classify_and_extract_bunker_email(
            cur, subject, body, sender_name, sender_email, scope_owner or None
        )
        email_cat = extracted_meta["email_category"]
        is_followup_cat = email_cat in (
            "CANCELLATION_REQUEST",
            "ORDER_CONFIRMATION",
            "QUOTATION_NEGOTIATION",
            "QUANTITY_AMENDMENT",
            "ETA_AMENDMENT",
            "DELIVERY_SCHEDULE",
            "QUALITY_COMPLAINT",
            "INVOICE_BDN_ENQUIRY",
        )
        matched_existing_enq = (
            _find_existing_enquiry_for_customer_email(
                cur,
                sender_email,
                subject,
                full_text,
                in_reply_to_ids,
                scope_owner or None,
                allow_cross_sender_vessel_match=is_followup_cat,
            )
            if (is_known_customer or is_followup_cat)
            else None
        )
        is_followup_update = bool(
            matched_existing_enq
            and (
                is_followup_cat
                or is_reply_subj
                or bool(re.search(r"\bENQ-\d{4}-[A-Z0-9]+\b", full_text, re.IGNORECASE))
            )
        )
        # Keep PDF messages available for manual review even when the file is scanned or its text has no known keywords.
        if is_relevant_bunker_email(sender_email, subject, clean_reply, rules, is_known_customer) or is_followup_update or bool(pdf_atts):
            record_owner = scope_owner or (
                (matched_existing_enq.get("owner_email") if matched_existing_enq else "") or active_mb or GMAIL_USER
            ).strip().lower()
            linked_enq_id = matched_existing_enq["id"] if is_followup_update and matched_existing_enq else ""
            email_kind = (
                "ENQUIRY_REVISION"
                if linked_enq_id and email_cat in ("QUANTITY_AMENDMENT", "ETA_AMENDMENT")
                else email_cat
            )
            dup_of_id = "" if linked_enq_id else (extracted_meta.get("duplicate_of_enquiry_id") or "")

            # Apply automatic enquiry state transitions for matched follow-up emails
            if linked_enq_id and matched_existing_enq:
                if email_cat == "CANCELLATION_REQUEST":
                    cur.execute(
                        """
                        UPDATE enquiries
                        SET cancellation_requested = TRUE,
                            cancellation_note = %s,
                            status = CASE WHEN status <> 'Cancelled' THEN 'Cancellation Review' ELSE status END
                        WHERE id = %s
                        """,
                        (clean_reply[:1200], linked_enq_id),
                    )
                    log_audit(cur, record_owner, "CANCELLATION_REQUESTED", linked_enq_id, f"from={sender_email}")
                elif email_cat == "ORDER_CONFIRMATION" and not matched_existing_enq.get("confirmed_at"):
                    cur.execute(
                        """
                        UPDATE enquiries
                        SET status = 'Confirmed',
                            confirmed_at = %s,
                            confirmation_note = %s
                        WHERE id = %s
                        """,
                        (now_iso, clean_reply[:1500], linked_enq_id),
                    )
                    log_audit(cur, record_owner, "CUSTOMER_CONFIRMED", linked_enq_id, f"from={sender_email}")
                elif email_cat == "QUOTATION_NEGOTIATION" and not matched_existing_enq.get("confirmed_at"):
                    cur.execute(
                        """
                        UPDATE enquiries
                        SET status = 'Revision Requested',
                            confirmation_note = %s
                        WHERE id = %s
                        """,
                        (clean_reply[:1500], linked_enq_id),
                    )
                    log_audit(cur, record_owner, "CUSTOMER_REVISION_REQUESTED", linked_enq_id, f"from={sender_email}")
                else:
                    log_audit(cur, record_owner, "CUSTOMER_UPDATE_EMAIL_RECEIVED", linked_enq_id, f"cat={email_cat}; from={sender_email}")

            cur.execute(
                """
                INSERT INTO emails (
                    id, sender_name, sender_email, subject, body, received_at, status, processed,
                    content_hash, has_attachments, attachment_names, owner_email, linked_enquiry_id,
                    email_kind, email_category, priority, extracted_json, duplicate_of_id
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'MATCHED', 0, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    msg_id,
                    sender_name,
                    sender_email,
                    subject,
                    body,
                    now_iso,
                    content_hash,
                    has_attachments,
                    att_names_str,
                    record_owner,
                    linked_enq_id,
                    email_kind,
                    email_cat,
                    extracted_meta.get("priority") or "Normal",
                    json.dumps(extracted_meta),
                    dup_of_id,
                ),
            )
            conn.commit()
            print(f"[NEW ENQUIRY EMAIL] Captured ({email_cat}/{extracted_meta.get('priority')}) from {sender_email}: {subject}" + (f" (linked -> {linked_enq_id})" if linked_enq_id else ""))
            return "matched_enquiry"
        else:
            print(f"[IGNORED UNRELATED EMAIL] {sender_email}: {subject}")
            return "ignored"
    finally:
        conn.close()


IMAP_POLL_LOCK = threading.Lock()


def _infer_mail_hosts(mailbox_email: str):
    domain = mailbox_email.split("@", 1)[1].strip().lower() if "@" in (mailbox_email or "") else ""
    if domain in ("outlook.com", "hotmail.com", "live.com", "office365.com"):
        return "outlook.office365.com", "smtp.office365.com", 587
    return "imap.gmail.com", "smtp.gmail.com", 465


def get_mailbox_config(cur, account_email: str) -> dict:
    acc_email = (account_email or "").strip()
    cur.execute(
        """
        SELECT email, mailbox_email, mailbox_app_password, imap_host, smtp_host, smtp_port
        FROM desk_accounts
        WHERE LOWER(email) = LOWER(%s)
        """,
        (acc_email,),
    )
    row = cur.fetchone()
    mb_email = ((row.get("mailbox_email") if row else "") or "").strip() or (row["email"] if row else acc_email)
    mb_pass = ((row.get("mailbox_app_password") if row else "") or "").strip()
    if (
        not mb_pass
        and mb_email
        and mb_email.lower() == GMAIL_USER.strip().lower()
        and GMAIL_APP_PASSWORD
        and "YOUR_16_CHAR" not in GMAIL_APP_PASSWORD
    ):
        mb_pass = GMAIL_APP_PASSWORD.strip()

    def_imap, def_smtp, def_port = _infer_mail_hosts(mb_email)
    imap_host = ((row.get("imap_host") if row else "") or "").strip() or def_imap
    smtp_host = ((row.get("smtp_host") if row else "") or "").strip() or def_smtp
    smtp_port = int((row.get("smtp_port") if row and row.get("smtp_port") else def_port) or def_port)
    return {
        "account_email": row["email"] if row else acc_email,
        "mailbox_email": mb_email,
        "mailbox_password": mb_pass,
        "imap_host": imap_host,
        "smtp_host": smtp_host,
        "smtp_port": smtp_port,
        "configured": bool(mb_email and mb_pass),
    }


def get_public_mailbox_config(cur, account_email: str) -> dict:
    cfg = get_mailbox_config(cur, account_email)
    return {k: v for k, v in cfg.items() if k != "mailbox_password"}


def get_active_desk_email(cur) -> str:
    cur.execute("SELECT email FROM desk_accounts WHERE is_active_session = TRUE AND active = TRUE LIMIT 1")
    row = cur.fetchone()
    return (row["email"] if row else "").strip()


def set_active_desk_session(cur, account_email: Optional[str]):
    if account_email:
        cur.execute("SELECT email FROM desk_accounts WHERE is_active_session = TRUE LIMIT 1")
        current = cur.fetchone()
        if current and current["email"].strip().lower() == account_email.strip().lower():
            return
        cur.execute("UPDATE desk_accounts SET is_active_session = FALSE WHERE is_active_session = TRUE")
        cur.execute(
            "UPDATE desk_accounts SET is_active_session = TRUE WHERE LOWER(email) = LOWER(%s)",
            (account_email.strip(),),
        )
    else:
        cur.execute("UPDATE desk_accounts SET is_active_session = FALSE WHERE is_active_session = TRUE")


def poll_gmail_once(target_account_email: Optional[str] = None):
    conn = get_db()
    try:
        cur = conn.cursor()
        acct = (target_account_email or "").strip() or get_active_desk_email(cur)
        if not acct:
            return {"synced": False, "reason": "Sign in to a desk account to sync its mailbox"}
        cfg = get_mailbox_config(cur, acct)
    finally:
        conn.close()

    if not cfg["configured"]:
        return {
            "synced": False,
            "mailbox_email": cfg["mailbox_email"],
            "reason": f"Configure email password / app password in Settings for {cfg['mailbox_email']}",
        }

    with IMAP_POLL_LOCK:
        mail = imaplib.IMAP4_SSL(cfg["imap_host"], 993, timeout=15)
        try:
            mail.login(cfg["mailbox_email"], cfg["mailbox_password"])
            mail.select("INBOX")
            status, data = mail.search(None, "UNSEEN")
            count = 0
            if status == "OK" and data and data[0]:
                for num in data[0].split()[-20:]:
                    res, msg_data = mail.fetch(num, "(RFC822)")
                    for response_part in msg_data:
                        if isinstance(response_part, tuple):
                            msg = email.message_from_bytes(response_part[1])
                            subject_parts = []
                            for raw_part, enc in decode_header(msg.get("Subject") or ""):
                                if isinstance(raw_part, bytes):
                                    subject_parts.append(raw_part.decode(enc or "utf-8", errors="ignore"))
                                else:
                                    subject_parts.append(raw_part)
                            subject = "".join(subject_parts)
                            from_header = msg.get("From", "")
                            sender_match = re.search(r"([^<]*)<([^>]+)>", from_header)
                            sender_name = sender_match.group(1).strip().strip('"') if sender_match else from_header
                            sender_email = sender_match.group(2).strip() if sender_match else from_header
                            msg_id = msg.get("Message-ID") or f"imap-{num.decode()}-{int(time.time())}"
                            in_reply_to_raw = f"{msg.get('In-Reply-To') or ''} {msg.get('References') or ''}"
                            in_reply_to_ids = re.findall(r"<[^>]+>", in_reply_to_raw)
                            received_local = now_local_iso()
                            date_hdr = msg.get("Date")
                            if date_hdr:
                                try:
                                    parsed_dt = parsedate_to_datetime(date_hdr)
                                    if parsed_dt.tzinfo is None:
                                        parsed_dt = parsed_dt.replace(tzinfo=timezone.utc)
                                    received_local = parsed_dt.astimezone().isoformat(timespec="seconds")
                                except Exception:
                                    pass
                            raw_body, att_text, att_names = extract_email_content_and_attachments(msg)
                            body = f"{raw_body}\n\n{att_text}".strip() if att_text else raw_body
                            parse_and_route_incoming_email(
                                msg_id,
                                sender_name,
                                sender_email,
                                subject,
                                body,
                                received_local,
                                in_reply_to_ids=in_reply_to_ids,
                                attachment_names=att_names,
                                owner_email=cfg["account_email"],
                            )
                            count += 1
            return {"synced": True, "checked": count, "mailbox_email": cfg["mailbox_email"]}
        except Exception as exc:
            return {"synced": False, "mailbox_email": cfg["mailbox_email"], "reason": f"IMAP login/sync failed for {cfg['mailbox_email']}: {exc}"}
        finally:
            try:
                mail.logout()
            except Exception:
                pass


def _fetch_live_shipandbunker_prices(timeout_sec: int = 12) -> tuple[list[dict], str]:
    """Fetch latest daily VLSFO, HSFO, and MGO bunker prices (USD/MT) from Ship & Bunker public prices table."""
    url = "https://shipandbunker.com/prices"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        raw_html = resp.read().decode("utf-8", errors="ignore")

    clean_cell = lambda s: re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", " ", s))).strip()
    row_pat = re.compile(
        r"^([A-Za-z][A-Za-z0-9\s/.\-]{1,40}?)\s+"
        r"\$([0-9,]+(?:\.\d+)?)\s+[+-]?[0-9,.]+\s+"
        r"\$([0-9,]+(?:\.\d+)?)\s+[+-]?[0-9,.]+\s+"
        r"\$([0-9,]+(?:\.\d+)?)\s+[+-]?[0-9,.]+"
        r"(?:\s+([A-Z][a-z]{2}\s+\d{1,2}))?$"
    )
    records = []
    seen_ports = set()
    latest_date = ""
    for tr_html in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", raw_html, re.IGNORECASE):
        text_row = clean_cell(tr_html)
        if "$" not in text_row:
            continue
        m = row_pat.match(text_row)
        if not m:
            continue
        port_name = m.group(1).strip()
        if port_name.lower().endswith("average") or port_name in seen_ports:
            continue
        seen_ports.add(port_name)
        date_str = (m.group(5) or "").strip()
        if date_str and not latest_date:
            latest_date = date_str
        src_label = f"Ship & Bunker Live ({date_str})" if date_str else "Ship & Bunker Live"
        vlsfo_p = float(m.group(2).replace(",", ""))
        hsfo_p = float(m.group(3).replace(",", ""))
        mgo_p = float(m.group(4).replace(",", ""))
        for grade, price in (("VLSFO", vlsfo_p), ("HSFO", hsfo_p), ("MGO", mgo_p)):
            if price > 0:
                records.append({
                    "port": port_name,
                    "fuel_grade": grade,
                    "market_price_mt": price,
                    "currency": "USD",
                    "source": src_label,
                })
    summary_source = f"Ship & Bunker Live ({latest_date})" if latest_date else "Ship & Bunker Live"
    return records, summary_source


def _sync_live_market_prices_db(conn) -> tuple[list[dict], str]:
    records, summary_source = _fetch_live_shipandbunker_prices()
    if not records:
        return [], summary_source
    cur = conn.cursor()
    now_iso = now_local_iso()
    for rec in records:
        port_s = rec["port"]
        grade_s = rec["fuel_grade"]
        port_slug = re.sub(r"[^A-Z0-9]", "", port_s.upper())[:6] or "PORT"
        mid = f"MKT-{port_slug}-{grade_s}"
        cur.execute(
            """
            INSERT INTO market_prices (id, port, fuel_grade, market_price_mt, currency, source, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (port, fuel_grade) DO UPDATE SET
                market_price_mt = EXCLUDED.market_price_mt,
                currency = EXCLUDED.currency,
                source = EXCLUDED.source,
                updated_at = EXCLUDED.updated_at
            """,
            (mid, port_s, grade_s, rec["market_price_mt"], rec["currency"], rec["source"], now_iso),
        )
    conn.commit()
    return records, summary_source


def market_price_sync_worker():
    time.sleep(2)
    while True:
        try:
            conn = get_db()
            try:
                recs, src = _sync_live_market_prices_db(conn)
                if recs:
                    print(f"[MARKET SYNC] Updated {len(recs)} live market benchmark entries ({src})")
            finally:
                conn.close()
        except Exception as e:
            print(f"[MARKET SYNC INFO] Live market refresh skipped: {e}")
        time.sleep(3600)


def poll_gmail_worker():
    while True:
        try:
            poll_gmail_once()
        except Exception as e:
            print(f"[IMAP POLL ERROR] {e}")
        time.sleep(5)


@app.on_event("startup")
def start_background_listener():
    thread = threading.Thread(target=poll_gmail_worker, daemon=True)
    thread.start()
    mkt_thread = threading.Thread(target=market_price_sync_worker, daemon=True)
    mkt_thread.start()


class LoginRequest(BaseModel):
    email: str
    password: str


class EnquiryCreate(BaseModel):
    id: str
    customer_name: str
    contact_name: Optional[str] = ""
    contact_email: Optional[str] = ""
    vessel_name: Optional[str] = ""
    imo: Optional[str] = ""
    port: str
    delivery_location: Optional[str] = ""
    delivery_type: Optional[str] = "Barge"
    eta_from: Optional[str] = ""
    eta_to: Optional[str] = ""
    etd: Optional[str] = ""
    fuel_grade: str
    min_qty: float
    max_qty: float
    uom: str = "MT"
    currency: str = "USD"
    payment_term: Optional[str] = "30 Days"
    remarks: Optional[str] = ""
    source_email_id: Optional[str] = None
    product_lines: Optional[List[dict]] = None
    revision_note: Optional[str] = ""
    priority: Optional[str] = "Normal"
    enquiry_type: Optional[str] = "New Bunker Enquiry"


class DraftCreate(BaseModel):
    id: str
    form: dict
    productRows: List[dict]
    updatedAt: Optional[str] = None


class VesselCreate(BaseModel):
    imo: str
    name: str
    call_sign: Optional[str] = ""
    grt: Optional[str] = ""
    flag: Optional[str] = ""
    vessel_type: Optional[str] = ""
    owner: Optional[str] = ""
    manager: Optional[str] = ""


class CustomerCreate(BaseModel):
    id: Optional[str] = None
    name: str
    contact_name: Optional[str] = ""
    email: Optional[str] = ""
    payment_term: Optional[str] = "30 Days"


class PortCreate(BaseModel):
    name: str
    country: Optional[str] = ""


class SupplierCreate(BaseModel):
    id: str
    name: str
    contact_person: Optional[str] = ""
    email: str
    fuel_grades: Optional[str] = "VLSFO, HSFO, MGO"
    ports: Optional[str] = "Singapore, Fujairah, Rotterdam"
    phone: Optional[str] = ""
    default_margin: Optional[float] = 0.0


class SupplierMarginUpdate(BaseModel):
    default_margin: float = 0.0


class SendRfqRequest(BaseModel):
    rfq_id: str
    enquiry_id: str
    vessel_name: str
    imo: Optional[str] = ""
    port: str
    fuel_grade: str
    min_qty: float
    max_qty: float
    uom: str = "MT"
    suppliers: List[dict]
    subject: str
    body: str


class AcceptQuoteRequest(BaseModel):
    quote_id: str
    margin_per_mt: float = 0.0


class QuoteDetailsUpdate(BaseModel):
    quoted_price_mt: Optional[float] = None
    currency: Optional[str] = None
    fuel_grade: Optional[str] = None
    validity: Optional[str] = None
    terms: Optional[str] = None
    margin_per_mt: Optional[float] = None
    offered_qty_mt: Optional[float] = None
    reviewed: Optional[bool] = None
    rfq_id: Optional[str] = None


class RetryRfqRequest(BaseModel):
    subject: Optional[str] = None
    body: Optional[str] = None


class SendOfferRequest(BaseModel):
    customer_email: str
    subject: str
    body: str
    margin_per_mt: float = 0.0
    offer_price_mt: Optional[float] = None
    validity: Optional[str] = ""
    terms: Optional[str] = ""
    grade_offers: Optional[List[dict]] = None


class MarketPriceUpdate(BaseModel):
    port: str
    fuel_grade: str
    market_price_mt: float
    currency: str = "USD"
    source: Optional[str] = "Manual Market Benchmark"


class ManualEmailIntake(BaseModel):
    sender_name: str
    sender_email: str
    subject: str
    body: str
    attachment_pdf_base64: Optional[str] = None
    attachment_pdf_name: Optional[str] = None


class FilterRulesUpdate(BaseModel):
    include_keywords: str
    exclude_keywords: str
    exclude_senders: str


class MailboxConfigUpdate(BaseModel):
    mailbox_email: Optional[str] = ""
    mailbox_app_password: Optional[str] = ""
    imap_host: Optional[str] = ""
    smtp_host: Optional[str] = ""
    smtp_port: Optional[int] = 465
    test_connection: bool = True


@app.get("/api/health")
def health():
    db_connected = False
    active_mailbox = ""
    configured = False
    try:
        conn = get_db()
        try:
            cur = conn.cursor()
            cur.execute("SELECT 1")
            db_connected = True
            active_acct = get_active_desk_email(cur)
            if active_acct:
                cfg = get_mailbox_config(cur, active_acct)
                active_mailbox = cfg["mailbox_email"]
                configured = cfg["configured"]
        finally:
            conn.close()
    except Exception:
        db_connected = False
    return {
        "status": "ok" if db_connected else "degraded",
        "database": "postgresql",
        "db_connected": db_connected,
        "gmail_user": active_mailbox,
        "smtp_imap_configured": configured,
    }


class DeskAccountUpsert(BaseModel):
    email: str
    password: Optional[str] = ""
    full_name: Optional[str] = ""
    role: Optional[str] = "Desk Trader"
    mailbox_email: Optional[str] = ""
    mailbox_app_password: Optional[str] = ""
    imap_host: Optional[str] = ""
    smtp_host: Optional[str] = ""
    smtp_port: Optional[int] = None


@app.get("/api/auth/accounts")
def list_desk_accounts(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        viewer = user["email"].strip().lower()
        cur.execute(
            """
            SELECT email, full_name, role
            FROM desk_accounts
            WHERE active = TRUE
            ORDER BY email ASC
            """
        )
        accounts = []
        for r in cur.fetchall():
            is_self = (r["email"] or "").strip().lower() == viewer
            if is_self:
                cfg = get_mailbox_config(cur, r["email"])
                accounts.append({
                    "email": r["email"],
                    "full_name": r.get("full_name") or "",
                    "role": r.get("role") or "Desk Trader",
                    "mailbox_email": cfg["mailbox_email"],
                    "imap_host": cfg["imap_host"],
                    "smtp_host": cfg["smtp_host"],
                    "smtp_port": cfg["smtp_port"],
                    "mailbox_configured": cfg["configured"],
                    "is_self": True,
                })
            else:
                accounts.append({
                    "email": r["email"],
                    "full_name": r.get("full_name") or "",
                    "role": r.get("role") or "Desk Trader",
                    "mailbox_email": "",
                    "imap_host": "",
                    "smtp_host": "",
                    "smtp_port": 0,
                    "mailbox_configured": False,
                    "is_self": False,
                })
        return {"accounts": accounts}
    finally:
        conn.close()


@app.post("/api/auth/accounts")
def upsert_desk_account(req: DeskAccountUpsert, user: dict = Depends(require_auth)):
    email_s = (req.email or "").strip()
    if not email_s or "@" not in email_s:
        raise HTTPException(status_code=400, detail="Enter a valid email address.")

    mb_email = (req.mailbox_email or email_s).strip()
    def_imap, def_smtp, def_port = _infer_mail_hosts(mb_email)
    imap_host = (req.imap_host or "").strip() or def_imap
    smtp_host = (req.smtp_host or "").strip() or def_smtp
    smtp_port = int(req.smtp_port or def_port or 465)
    mb_pw = (req.mailbox_app_password or "").strip()

    conn = get_db()
    try:
        cur = conn.cursor()
        viewer = user["email"].strip().lower()
        is_self = email_s.lower() == viewer
        if not is_self and not _is_desk_admin(cur, user["email"]):
            raise HTTPException(status_code=403, detail="Only Lead Bunker Trader accounts can manage other desk accounts.")

        cur.execute("SELECT email, password, role, mailbox_email, imap_host, smtp_host, smtp_port FROM desk_accounts WHERE LOWER(email) = LOWER(%s)", (email_s,))
        existing = cur.fetchone()
        raw_pw = (req.password or "").strip()
        if not existing and len(raw_pw) < 4:
            raise HTTPException(status_code=400, detail="Desk login password (min 4 characters) is required for new accounts.")

        if existing:
            canonical_email = existing["email"]
            pw_hash = hash_password(raw_pw) if raw_pw else existing["password"]
            next_role = (req.role or existing.get("role") or "Desk Trader").strip() if _is_desk_admin(cur, user["email"]) else (existing.get("role") or "Desk Trader")
            if is_self and mb_pw:
                cur.execute(
                    """
                    UPDATE desk_accounts
                    SET password = %s, full_name = %s, role = %s, active = TRUE,
                        mailbox_email = %s, mailbox_app_password = %s, imap_host = %s, smtp_host = %s, smtp_port = %s
                    WHERE LOWER(email) = LOWER(%s)
                    """,
                    (pw_hash, (req.full_name or "").strip(), next_role, mb_email, mb_pw, imap_host, smtp_host, smtp_port, canonical_email),
                )
            elif is_self:
                cur.execute(
                    """
                    UPDATE desk_accounts
                    SET password = %s, full_name = %s, role = %s, active = TRUE,
                        mailbox_email = %s, imap_host = %s, smtp_host = %s, smtp_port = %s
                    WHERE LOWER(email) = LOWER(%s)
                    """,
                    (pw_hash, (req.full_name or "").strip(), next_role, mb_email, imap_host, smtp_host, smtp_port, canonical_email),
                )
            else:
                # Admin updating another user's desk profile/password never overwrites their private mailbox config or app password
                cur.execute(
                    """
                    UPDATE desk_accounts
                    SET password = %s, full_name = %s, role = %s, active = TRUE
                    WHERE LOWER(email) = LOWER(%s)
                    """,
                    (pw_hash, (req.full_name or "").strip(), next_role, canonical_email),
                )
        else:
            canonical_email = email_s.lower()
            cur.execute(
                """
                INSERT INTO desk_accounts (
                    email, password, full_name, role, active,
                    mailbox_email, mailbox_app_password, imap_host, smtp_host, smtp_port
                )
                VALUES (%s, %s, %s, %s, TRUE, %s, %s, %s, %s, %s)
                """,
                (canonical_email, hash_password(raw_pw), (req.full_name or "").strip(), (req.role or "Desk Trader").strip(), mb_email, mb_pw, imap_host, smtp_host, smtp_port),
            )
        cfg = get_mailbox_config(cur, canonical_email) if is_self else {"mailbox_email": "", "configured": False}
        log_audit(cur, user["email"], "DESK_ACCOUNT_SAVED", canonical_email, f"role={(req.role or 'Desk Trader').strip()}")
        conn.commit()
    finally:
        conn.close()

    conn_ok = False
    conn_err = None
    if is_self and mb_pw and cfg["configured"]:
        try:
            mail = imaplib.IMAP4_SSL(cfg["imap_host"], 993, timeout=10)
            try:
                mail.login(cfg["mailbox_email"], cfg["mailbox_password"])
                conn_ok = True
            finally:
                try:
                    mail.logout()
                except Exception:
                    pass
        except Exception as exc:
            conn_err = str(exc)

    return {
        "status": "saved",
        "email": canonical_email,
        "mailbox_configured": cfg["configured"] if is_self else False,
        "connection_ok": conn_ok,
        "connection_error": conn_err,
    }


@app.delete("/api/auth/accounts/{account_email}")
def deactivate_desk_account(account_email: str, user: dict = Depends(require_auth)):
    target = (account_email or "").strip()
    if target.lower() == user["email"].strip().lower():
        raise HTTPException(status_code=400, detail="You cannot remove the currently signed-in account.")
    conn = get_db()
    try:
        cur = conn.cursor()
        if not _is_desk_admin(cur, user["email"]):
            raise HTTPException(status_code=403, detail="Only Lead Bunker Trader accounts can remove other desk accounts.")
        cur.execute(
            "UPDATE desk_accounts SET active = FALSE, is_active_session = FALSE WHERE LOWER(email) = LOWER(%s)",
            (target,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Desk account not found.")
        log_audit(cur, user["email"], "DESK_ACCOUNT_REMOVED", target)
        conn.commit()
        return {"status": "removed", "email": target}
    finally:
        conn.close()


class AccountCheckRequest(BaseModel):
    email: str


@app.post("/api/auth/check")
def check_desk_account(req: AccountCheckRequest):
    email_s = (req.email or "").strip()
    if not email_s:
        return {"valid_user": False, "inactive": False, "message": "Enter a desk email address."}
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT email, active FROM desk_accounts WHERE LOWER(email) = LOWER(%s)",
            (email_s,),
        )
        acc = cur.fetchone()
        if acc and acc["active"]:
            return {"valid_user": True, "inactive": False, "canonical_email": acc["email"], "message": "Valid user"}
        if acc and not acc["active"]:
            return {"valid_user": False, "inactive": True, "message": "Account is deactivated."}
        return {"valid_user": False, "inactive": False, "message": "Invalid user — not an authorized desk user."}
    finally:
        conn.close()


@app.post("/api/auth/verify-password")
def verify_desk_password_only(req: LoginRequest):
    email_s = (req.email or "").strip()
    if not email_s or not req.password:
        raise HTTPException(status_code=400, detail="Email and password are required.")
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT email, password, active FROM desk_accounts WHERE LOWER(email) = LOWER(%s)",
            (email_s,),
        )
        acc = cur.fetchone()
        if not acc:
            raise HTTPException(status_code=401, detail="Invalid user — this email is not an authorized desk account.")
        if not acc["active"]:
            raise HTTPException(status_code=403, detail="Account is deactivated. Login rejected.")
        if not verify_password(req.password, acc["password"]):
            raise HTTPException(status_code=401, detail="Valid user, but invalid desk password.")
        return {"valid": True, "email": acc["email"]}
    finally:
        conn.close()


@app.post("/api/auth/login")
def login_desk_account(req: LoginRequest):
    email_s = (req.email or "").strip()
    if not email_s or not req.password:
        raise HTTPException(status_code=400, detail="Desk email and password are required.")
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT email, password, full_name, role, active FROM desk_accounts WHERE LOWER(email) = LOWER(%s)",
            (email_s,),
        )
        acc = cur.fetchone()
        if not acc:
            raise HTTPException(status_code=401, detail="Invalid user — this email is not an authorized desk account.")
        if not acc["active"]:
            raise HTTPException(status_code=403, detail="Account is deactivated. Login rejected.")
        if not verify_password(req.password, acc["password"]):
            raise HTTPException(status_code=401, detail="Valid user, but invalid desk password.")
        token = create_session_token(acc["email"], acc["role"])
        set_active_desk_session(cur, acc["email"])
        mb_pub = get_public_mailbox_config(cur, acc["email"])
        log_audit(cur, acc["email"], "LOGIN", acc["email"], f"role={acc['role']}; mailbox={mb_pub['mailbox_email']}")
        conn.commit()
        return {
            "status": "authenticated",
            "email": acc["email"],
            "full_name": acc["full_name"],
            "role": acc["role"],
            "token": token,
            "mailbox": mb_pub,
        }
    finally:
        conn.close()


@app.post("/api/auth/logout")
def logout_desk_account(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        jti = user.get("jti")
        if jti:
            cur.execute(
                "INSERT INTO revoked_tokens (jti, revoked_at) VALUES (%s, %s) ON CONFLICT (jti) DO NOTHING",
                (jti, now_local_iso()),
            )
        set_active_desk_session(cur, None)
        log_audit(cur, user["email"], "LOGOUT", user["email"])
        conn.commit()
        return {"status": "logged_out"}
    finally:
        conn.close()


@app.put("/api/auth/mailbox")
def update_user_mailbox(req: MailboxConfigUpdate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        mb_email = (req.mailbox_email or user["email"]).strip()
        def_imap, def_smtp, def_port = _infer_mail_hosts(mb_email)
        imap_host = (req.imap_host or "").strip() or def_imap
        smtp_host = (req.smtp_host or "").strip() or def_smtp
        smtp_port = int(req.smtp_port or def_port or 465)

        if req.mailbox_app_password and req.mailbox_app_password.strip():
            cur.execute(
                """
                UPDATE desk_accounts
                SET mailbox_email = %s, mailbox_app_password = %s, imap_host = %s, smtp_host = %s, smtp_port = %s
                WHERE LOWER(email) = LOWER(%s)
                """,
                (mb_email, req.mailbox_app_password.strip(), imap_host, smtp_host, smtp_port, user["email"]),
            )
        else:
            cur.execute(
                """
                UPDATE desk_accounts
                SET mailbox_email = %s, imap_host = %s, smtp_host = %s, smtp_port = %s
                WHERE LOWER(email) = LOWER(%s)
                """,
                (mb_email, imap_host, smtp_host, smtp_port, user["email"]),
            )
        set_active_desk_session(cur, user["email"])
        cfg = get_mailbox_config(cur, user["email"])
        log_audit(cur, user["email"], "MAILBOX_CONFIGURED", cfg["mailbox_email"], f"imap={cfg['imap_host']}; smtp={cfg['smtp_host']}:{cfg['smtp_port']}")
        conn.commit()
    finally:
        conn.close()

    conn_ok = False
    conn_err = None
    if req.test_connection and cfg["configured"]:
        try:
            mail = imaplib.IMAP4_SSL(cfg["imap_host"], 993, timeout=10)
            try:
                mail.login(cfg["mailbox_email"], cfg["mailbox_password"])
                conn_ok = True
            finally:
                try:
                    mail.logout()
                except Exception:
                    pass
        except Exception as exc:
            conn_err = str(exc)

    pub_cfg = {k: v for k, v in cfg.items() if k != "mailbox_password"}
    return {
        "status": "saved",
        "mailbox": pub_cfg,
        "connection_ok": conn_ok,
        "connection_error": conn_err,
    }


@app.post("/api/sync")
def trigger_sync(user: dict = Depends(require_auth)):
    return poll_gmail_once(user["email"])


def analyze_forwarded_email(em: dict, desk_map: dict) -> dict:
    subj = (em.get("subject") or "").strip()
    body = em.get("body") or ""
    sender_email = (em.get("sender_email") or "").strip()
    sender_name = (em.get("sender_name") or "").strip()

    has_re_subject = bool(re.match(r"^\s*re\s*:", subj, re.IGNORECASE))
    has_fw_subject = bool(re.match(r"^(?:fw|fwd)\s*:", subj, re.IGNORECASE))
    fw_body_pattern = (
        r"(?:----------\s*Forwarded message\s*---------|Begin forwarded message:)"
        if has_re_subject and not has_fw_subject
        else r"(?:----------\s*Forwarded message\s*---------|Begin forwarded message:|-----Original Message-----|^\s*From:\s*.+@.+)"
    )
    has_fw_body = bool(
        re.search(
            fw_body_pattern,
            body,
            re.IGNORECASE | re.MULTILINE,
        )
    )
    emp = desk_map.get(sender_email.lower())
    is_forwarded = has_fw_subject or has_fw_body or bool(emp)
    forwarded_by_employee = bool(emp) and is_forwarded

    orig_name = ""
    orig_email = ""
    if is_forwarded and body:
        m_angle = re.search(
            r"^\s*From:\s*(?:\"?([^\"<\r\n]+?)\"?\s*)?<\s*([^>\s]+@[^>\s]+)\s*>",
            body,
            re.IGNORECASE | re.MULTILINE,
        )
        if m_angle:
            orig_name = (m_angle.group(1) or "").strip()
            orig_email = (m_angle.group(2) or "").strip()
        else:
            m_plain = re.search(
                r"^\s*From:\s*([^\s@\r\n]+@[^\s@\r\n]+)",
                body,
                re.IGNORECASE | re.MULTILINE,
            )
            if m_plain:
                orig_email = m_plain.group(1).strip()

    forwarded_by = ""
    if is_forwarded:
        if emp:
            forwarded_by = emp.get("full_name") or emp.get("email") or sender_email
        else:
            forwarded_by = sender_name or sender_email

    return {
        **em,
        "is_forwarded": is_forwarded,
        "forwarded_by_employee": forwarded_by_employee,
        "forwarded_by": forwarded_by,
        "original_sender_name": orig_name,
        "original_sender_email": orig_email,
    }


@app.get("/api/state")
def get_platform_state(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        set_active_desk_session(cur, user["email"])
        conn.commit()
        mailbox_pub = get_public_mailbox_config(cur, user["email"])

        viewer = user["email"].strip().lower()
        cur.execute("SELECT email, full_name, role FROM desk_accounts WHERE active = TRUE ORDER BY email ASC")
        acc_rows = cur.fetchall()
        desk_map = {r["email"].strip().lower(): dict(r) for r in acc_rows if r.get("email")}
        desk_accounts_pub = []
        for r in acc_rows:
            is_self = (r["email"] or "").strip().lower() == viewer
            if is_self:
                c = get_mailbox_config(cur, r["email"])
                desk_accounts_pub.append({
                    "email": r["email"],
                    "full_name": r.get("full_name") or "",
                    "role": r.get("role") or "Desk Trader",
                    "mailbox_email": c["mailbox_email"],
                    "imap_host": c["imap_host"],
                    "smtp_host": c["smtp_host"],
                    "smtp_port": c["smtp_port"],
                    "mailbox_configured": c["configured"],
                    "is_self": True,
                })
            else:
                desk_accounts_pub.append({
                    "email": r["email"],
                    "full_name": r.get("full_name") or "",
                    "role": r.get("role") or "Desk Trader",
                    "mailbox_email": "",
                    "imap_host": "",
                    "smtp_host": "",
                    "smtp_port": 0,
                    "mailbox_configured": False,
                    "is_self": False,
                })

        cur.execute(
            "SELECT * FROM emails WHERE status = 'MATCHED' AND LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY received_at DESC",
            (user["email"],),
        )
        emails = []
        for r in cur.fetchall():
            em_d = analyze_forwarded_email(dict(r), desk_map)
            try:
                em_d["extracted"] = json.loads(em_d.get("extracted_json") or "{}") if em_d.get("extracted_json") else None
            except Exception:
                em_d["extracted"] = None
            emails.append(em_d)

        cur.execute(
            "SELECT * FROM enquiries WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY created_at DESC",
            (user["email"],),
        )
        enquiries = []
        for r in cur.fetchall():
            ed = dict(r)
            try:
                ed["product_lines"] = json.loads(ed.get("product_lines_json") or "[]") if ed.get("product_lines_json") else []
            except Exception:
                ed["product_lines"] = []
            enquiries.append(ed)

        cur.execute(
            "SELECT * FROM drafts WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY updated_at DESC",
            (user["email"],),
        )
        draft_rows = cur.fetchall()
        drafts = []
        for d in draft_rows:
            try:
                payload = json.loads(d["payload_json"])
            except Exception:
                payload = {}
            drafts.append({
                "id": d["id"],
                "form": payload.get("form", {}),
                "productRows": payload.get("productRows", []),
                "updatedAt": payload.get("updatedAt") or d["updated_at"],
            })

        cur.execute("SELECT * FROM suppliers ORDER BY name ASC")
        suppliers = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "SELECT * FROM rfqs WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY created_at DESC",
            (user["email"],),
        )
        rfqs = [dict(r) for r in cur.fetchall()]
        cur.execute(
            """
            SELECT rs.rfq_id, rs.supplier_name, rs.supplier_email
            FROM rfq_suppliers rs
            JOIN rfqs r ON r.id = rs.rfq_id
            WHERE LOWER(COALESCE(r.owner_email, '')) = LOWER(%s)
            """,
            (user["email"],),
        )
        rfq_sup_map = {}
        for s in cur.fetchall():
            rfq_sup_map.setdefault(s["rfq_id"], []).append({
                "supplier_name": s["supplier_name"],
                "supplier_email": s["supplier_email"],
            })
        cur.execute(
            """
            SELECT rl.rfq_id, rl.fuel_grade, rl.min_qty, rl.max_qty, rl.uom
            FROM rfq_lines rl
            JOIN rfqs r ON r.id = rl.rfq_id
            WHERE LOWER(COALESCE(r.owner_email, '')) = LOWER(%s)
            ORDER BY rl.id ASC
            """,
            (user["email"],),
        )
        rfq_lines_map = {}
        for ln in cur.fetchall():
            rfq_lines_map.setdefault(ln["rfq_id"], []).append({
                "fuel_grade": ln["fuel_grade"],
                "min_qty": ln["min_qty"],
                "max_qty": ln["max_qty"],
                "uom": ln["uom"] or "MT",
            })
        for r in rfqs:
            r["suppliers"] = rfq_sup_map.get(r["id"], [])
            r["lines"] = rfq_lines_map.get(r["id"], [])

        cur.execute(
            "SELECT sender_email, subject, body, received_at FROM emails WHERE status = 'SUPPLIER_QUOTE' AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)",
            (user["email"],),
        )
        quote_email_meta = {
            (r["sender_email"].strip().lower(), r["received_at"]): r
            for r in cur.fetchall()
            if r.get("sender_email")
        }

        cur.execute(
            "SELECT * FROM supplier_quotes WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY received_at DESC",
            (user["email"],),
        )
        quotes = []
        for r in cur.fetchall():
            qd = dict(r)
            src_em = quote_email_meta.get(((qd.get("supplier_email") or "").strip().lower(), qd.get("received_at")))
            fw_info = analyze_forwarded_email(
                {
                    "sender_name": qd.get("supplier_name"),
                    "sender_email": qd.get("supplier_email"),
                    "subject": src_em.get("subject", "") if src_em else "",
                    "body": qd.get("raw_reply") or (src_em.get("body", "") if src_em else ""),
                },
                desk_map,
            )
            qd["is_forwarded"] = fw_info["is_forwarded"]
            qd["forwarded_by_employee"] = fw_info["forwarded_by_employee"]
            qd["forwarded_by"] = fw_info["forwarded_by"]
            quotes.append(qd)

        # Enrich each RFQ and its suppliers with grade-wise quoted vs. pending breakdown
        quotes_by_rfq = {}
        for qd in quotes:
            rid = qd.get("rfq_id")
            if rid:
                quotes_by_rfq.setdefault(rid, []).append(qd)
        for r in rfqs:
            req_grades = []
            seen_g = set()
            for ln in r.get("lines") or []:
                g = (ln.get("fuel_grade") or "").strip().upper()
                if g and g not in seen_g:
                    seen_g.add(g)
                    req_grades.append(g)
            if not req_grades:
                for tok in _split_csv_tokens(r.get("fuel_grade")):
                    g = tok.strip().upper()
                    if g and g not in seen_g:
                        seen_g.add(g)
                        req_grades.append(g)
            r_quotes = [
                qd for qd in quotes_by_rfq.get(r["id"], [])
                if qd.get("is_latest") is not False and (qd.get("status") or "") != "Withdrawn" and float(qd.get("quoted_price_mt") or 0) > 0
            ]
            quoted_set = set()
            sup_quoted_map = {}
            for qd in r_quotes:
                qg = (qd.get("fuel_grade") or "").split(",")[0].strip().upper()
                if not qg:
                    continue
                if not req_grades or qg in seen_g:
                    quoted_set.add(qg)
                sup_em = (qd.get("supplier_email") or "").strip().lower()
                if sup_em:
                    sup_quoted_map.setdefault(sup_em, set()).add(qg)
            r["requested_grades"] = req_grades
            r["quoted_grades"] = [g for g in req_grades if g in quoted_set]
            r["pending_grades"] = [g for g in req_grades if g not in quoted_set]
            for sup in r.get("suppliers") or []:
                sup_em = (sup.get("supplier_email") or "").strip().lower()
                sq_set = sup_quoted_map.get(sup_em, set())
                sup["quoted_grades"] = [g for g in req_grades if g in sq_set] if req_grades else sorted(sq_set)
                sup["pending_grades"] = [g for g in req_grades if g not in sq_set]

        cur.execute(
            "SELECT imo, name, call_sign AS \"callSign\", grt, flag, vessel_type AS type, owner, manager FROM vessels ORDER BY name ASC"
        )
        vessels = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "SELECT id, name, contact_name AS contact, email, payment_term AS term FROM customers ORDER BY name ASC"
        )
        customers = [dict(r) for r in cur.fetchall()]

        cur.execute("SELECT name FROM ports ORDER BY name ASC")
        ports = [r["name"] for r in cur.fetchall()]

        filter_rules = get_filter_rules(cur)

        cur.execute(
            "SELECT * FROM customer_offers WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY sent_at DESC",
            (user["email"],),
        )
        offers = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "SELECT * FROM supplier_confirmations WHERE LOWER(COALESCE(owner_email, '')) = LOWER(%s) ORDER BY sent_at DESC",
            (user["email"],),
        )
        supplier_confirmations = [dict(r) for r in cur.fetchall()]

        cur.execute("SELECT * FROM market_prices ORDER BY port ASC, fuel_grade ASC")
        market_prices = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "SELECT * FROM audit_logs WHERE LOWER(COALESCE(actor_email, '')) = LOWER(%s) ORDER BY created_at DESC LIMIT 50",
            (user["email"],),
        )
        audit_logs = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT id, sender_name, sender_email, subject, body, received_at, status, attachment_names, linked_enquiry_id, email_kind
            FROM emails
            WHERE status IN ('MATCHED', 'CONVERTED', 'SUPPLIER_QUOTE', 'CUSTOMER_CONFIRMATION', 'CUSTOMER_REVISION_REQUEST')
              AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)
            ORDER BY received_at DESC
            LIMIT 250
            """,
            (user["email"],),
        )
        email_archive = [dict(r) for r in cur.fetchall()]

        return {
            "emails": emails,
            "email_archive": email_archive,
            "enquiries": enquiries,
            "drafts": drafts,
            "suppliers": suppliers,
            "rfqs": rfqs,
            "quotes": quotes,
            "offers": offers,
            "supplier_confirmations": supplier_confirmations,
            "market_prices": market_prices,
            "vessels": vessels,
            "customers": customers,
            "ports": ports,
            "filter_rules": filter_rules,
            "audit_logs": audit_logs,
            "mailbox": mailbox_pub,
            "desk_accounts": desk_accounts_pub,
        }
    finally:
        conn.close()


@app.get("/api/audit-logs")
def get_audit_logs(limit: int = 200, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        safe_limit = max(1, min(int(limit or 200), 500))
        cur.execute(
            "SELECT * FROM audit_logs WHERE LOWER(COALESCE(actor_email, '')) = LOWER(%s) ORDER BY created_at DESC LIMIT %s",
            (user["email"], safe_limit),
        )
        return {"logs": [dict(r) for r in cur.fetchall()]}
    finally:
        conn.close()


@app.get("/api/backup")
def export_backup_snapshot(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        owner_l = user["email"].strip().lower()
        snapshot = {
            "exported_at": now_local_iso(),
            "exported_by": user["email"],
            "database": "postgresql",
            "tables": {},
        }
        cur.execute("SELECT * FROM enquiries WHERE LOWER(COALESCE(owner_email, '')) = %s", (owner_l,))
        snapshot["tables"]["enquiries"] = [dict(r) for r in cur.fetchall()]
        cur.execute(
            "SELECT el.* FROM enquiry_lines el JOIN enquiries e ON e.id = el.enquiry_id WHERE LOWER(COALESCE(e.owner_email, '')) = %s",
            (owner_l,),
        )
        snapshot["tables"]["enquiry_lines"] = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT * FROM rfqs WHERE LOWER(COALESCE(owner_email, '')) = %s", (owner_l,))
        snapshot["tables"]["rfqs"] = [dict(r) for r in cur.fetchall()]
        cur.execute(
            "SELECT rl.* FROM rfq_lines rl JOIN rfqs r ON r.id = rl.rfq_id WHERE LOWER(COALESCE(r.owner_email, '')) = %s",
            (owner_l,),
        )
        snapshot["tables"]["rfq_lines"] = [dict(r) for r in cur.fetchall()]
        cur.execute(
            "SELECT rs.* FROM rfq_suppliers rs JOIN rfqs r ON r.id = rs.rfq_id WHERE LOWER(COALESCE(r.owner_email, '')) = %s",
            (owner_l,),
        )
        snapshot["tables"]["rfq_suppliers"] = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT * FROM supplier_quotes WHERE LOWER(COALESCE(owner_email, '')) = %s", (owner_l,))
        snapshot["tables"]["supplier_quotes"] = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT * FROM customer_offers WHERE LOWER(COALESCE(owner_email, '')) = %s", (owner_l,))
        snapshot["tables"]["customer_offers"] = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT * FROM supplier_confirmations WHERE LOWER(COALESCE(owner_email, '')) = %s", (owner_l,))
        snapshot["tables"]["supplier_confirmations"] = [dict(r) for r in cur.fetchall()]
        for tbl in ["customers", "vessels", "suppliers", "ports", "market_prices", "email_filter_rules"]:
            cur.execute(f"SELECT * FROM {tbl}")
            snapshot["tables"][tbl] = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT * FROM audit_logs WHERE LOWER(COALESCE(actor_email, '')) = %s ORDER BY created_at DESC", (owner_l,))
        snapshot["tables"]["audit_logs"] = [dict(r) for r in cur.fetchall()]
        log_audit(cur, user["email"], "BACKUP_EXPORT", "", f"Exported {len(snapshot['tables'])} scoped tables")
        conn.commit()
        return snapshot
    finally:
        conn.close()


@app.post("/api/emails/intake")
def intake_email(req: ManualEmailIntake, user: dict = Depends(require_auth)):
    body = req.body.strip()
    attachment_names = []
    if req.attachment_pdf_base64:
        filename = os.path.basename((req.attachment_pdf_name or "attachment.pdf").strip())
        if not filename.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail="Only PDF attachments are supported.")
        if len(req.attachment_pdf_base64) > 21_000_000:
            raise HTTPException(status_code=413, detail="PDF attachment must be 15 MB or smaller.")
        try:
            pdf_bytes = base64.b64decode(req.attachment_pdf_base64, validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(status_code=400, detail="The uploaded PDF could not be read.")
        if len(pdf_bytes) > 15 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="PDF attachment must be 15 MB or smaller.")
        if b"%PDF-" not in pdf_bytes[:1024]:
            raise HTTPException(status_code=400, detail="The selected file is not a valid PDF.")
        pdf_text = _extract_pdf_text(pdf_bytes)
        pdf_content = pdf_text or "Text extraction unavailable; manual review required."
        body = f"{body}\n\n[PDF {filename}]\n{pdf_content}".strip()
        attachment_names.append(filename)
    if not body:
        raise HTTPException(status_code=422, detail="Enter an email body or attach a text-based PDF.")

    msg_id = f"manual-{int(time.time() * 1000)}"
    route = parse_and_route_incoming_email(
        msg_id, req.sender_name, req.sender_email, req.subject, body,
        attachment_names=attachment_names,
        owner_email=user["email"].strip().lower(),
    )
    return {"status": "processed", "id": msg_id, "route": route}


class EmailReplyRequest(BaseModel):
    to_email: str
    subject: str
    body: str
    mark_processed: bool = True


class ResolveCancellationRequest(BaseModel):
    action: str  # "approve_cancel" or "reject_cancel"
    note: Optional[str] = ""


@app.post("/api/emails/{email_id}/reply")
def reply_to_inbox_email(email_id: str, req: EmailReplyRequest, user: dict = Depends(require_auth)):
    to_addr = (req.to_email or "").strip()
    if not _is_valid_email(to_addr):
        raise HTTPException(status_code=400, detail="Enter a valid recipient email address.")
    conn = get_db()
    try:
        cur = conn.cursor()
        em = _assert_record_owner(cur, "emails", email_id, user["email"], "Email")
        mailbox_cfg = get_mailbox_config(cur, user["email"])
        smtp_sent = False
        smtp_error = ""
        if mailbox_cfg.get("configured"):
            try:
                sender_addr = mailbox_cfg["mailbox_email"]
                smtp_host = mailbox_cfg.get("smtp_host") or "smtp.gmail.com"
                smtp_port = int(mailbox_cfg.get("smtp_port") or 465)
                msg = MIMEMultipart()
                msg["From"] = sender_addr
                msg["To"] = to_addr
                msg["Subject"] = req.subject
                if "@" in str(email_id):
                    raw_mid = str(email_id).strip()
                    mid_hdr = raw_mid if raw_mid.startswith("<") else f"<{raw_mid}>"
                    msg["In-Reply-To"] = mid_hdr
                    msg["References"] = mid_hdr
                msg.attach(MIMEText(req.body, "plain"))
                server_cm = smtplib.SMTP_SSL(smtp_host, 465, timeout=15) if smtp_port == 465 else smtplib.SMTP(smtp_host, smtp_port, timeout=15)
                with server_cm as server:
                    if smtp_port != 465:
                        server.starttls()
                    server.login(sender_addr, mailbox_cfg["mailbox_password"])
                    server.sendmail(sender_addr, [to_addr], msg.as_string())
                smtp_sent = True
            except Exception as exc:
                smtp_error = str(exc)

        if req.mark_processed:
            cur.execute("UPDATE emails SET status = 'CONVERTED', processed = 1 WHERE id = %s", (email_id,))
        log_audit(cur, user["email"], "EMAIL_REPLY_SENT", email_id, f"cat={em.get('email_category') or ''}; to={to_addr}; smtp={smtp_sent}")
        conn.commit()
        return {"status": "replied", "smtp_sent": smtp_sent, "smtp_error": smtp_error, "to_email": to_addr}
    finally:
        conn.close()


@app.post("/api/enquiries/{enquiry_id}/resolve-cancellation")
def resolve_enquiry_cancellation(enquiry_id: str, req: ResolveCancellationRequest, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        enq = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")
        if req.action == "approve_cancel":
            cur.execute(
                """
                UPDATE enquiries
                SET status = 'Cancelled',
                    cancellation_requested = FALSE,
                    cancellation_note = CASE WHEN %s <> '' THEN %s ELSE COALESCE(cancellation_note, '') END
                WHERE id = %s
                """,
                ((req.note or "").strip(), (req.note or "").strip(), enquiry_id),
            )
            log_audit(cur, user["email"], "ORDER_CANCELLED", enquiry_id, req.note or "Approved cancellation request")
            conn.commit()
            return {"status": "cancelled", "id": enquiry_id}
        else:
            cur.execute(
                """
                UPDATE enquiries
                SET cancellation_requested = FALSE,
                    status = CASE
                        WHEN confirmed_at IS NOT NULL AND confirmed_at <> '' THEN 'Confirmed'
                        WHEN offer_sent_at IS NOT NULL THEN 'Offer Sent to Customer'
                        WHEN cost_price_mt IS NOT NULL THEN 'Cost & Offer Ready'
                        ELSE 'Enquiry'
                    END
                WHERE id = %s
                """,
                (enquiry_id,),
            )
            log_audit(cur, user["email"], "CANCELLATION_REJECTED", enquiry_id, req.note or "Kept active")
            conn.commit()
            return {"status": "retained", "id": enquiry_id}
    finally:
        conn.close()


@app.delete("/api/emails/{email_id}")
def dismiss_email(email_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        _assert_record_owner(cur, "emails", email_id, user["email"], "Email")
        cur.execute("UPDATE emails SET status = 'DISMISSED', content_hash = '' WHERE id = %s", (email_id,))
        log_audit(cur, user["email"], "EMAIL_DISMISSED", email_id)
        conn.commit()
        return {"status": "dismissed"}
    finally:
        conn.close()


def _summarize_enquiry_requirement_changes(
    existing_enq: dict,
    old_lines: List[dict],
    req: EnquiryCreate,
    new_lines: List[dict],
) -> tuple[bool, str]:
    """Compare existing enquiry requirements with incoming update; return (changed, summary)."""
    diffs: List[str] = []

    def _norm_lines(rows: List[dict], fallback_grade: str, fallback_min: float, fallback_max: float, fallback_uom: str) -> dict:
        out = {}
        src = rows or [{"fuel_grade": fallback_grade, "min_qty": fallback_min, "max_qty": fallback_max, "uom": fallback_uom}]
        for r in src:
            g = (r.get("product") or r.get("fuel_grade") or fallback_grade or "").strip().upper()
            if not g:
                continue
            out[g] = (
                float(r.get("min_qty") if r.get("min_qty") is not None else (fallback_min or 0)),
                float(r.get("max_qty") if r.get("max_qty") is not None else (fallback_max or 0)),
                (r.get("uom") or fallback_uom or "MT").strip().upper(),
            )
        return out

    old_map = _norm_lines(
        old_lines,
        existing_enq.get("fuel_grade") or "",
        float(existing_enq.get("min_qty") or 0),
        float(existing_enq.get("max_qty") or 0),
        existing_enq.get("uom") or "MT",
    )
    new_map = _norm_lines(
        new_lines,
        req.fuel_grade,
        float(req.min_qty or 0),
        float(req.max_qty or 0),
        req.uom or "MT",
    )

    def _fmt_q(q_tuple):
        mn, mx, u = q_tuple
        mn_s = f"{mn:g}"
        mx_s = f"{mx:g}"
        return f"{mn_s} {u}" if mn_s == mx_s else f"{mn_s}-{mx_s} {u}"

    for grade in sorted(set(old_map.keys()) | set(new_map.keys())):
        if grade not in old_map:
            diffs.append(f"Added {grade}: {_fmt_q(new_map[grade])}")
        elif grade not in new_map:
            diffs.append(f"Removed {grade} ({_fmt_q(old_map[grade])})")
        elif old_map[grade] != new_map[grade]:
            diffs.append(f"{grade}: {_fmt_q(old_map[grade])} → {_fmt_q(new_map[grade])}")

    old_ports = [p.lower() for p in _split_csv_tokens(existing_enq.get("port"))]
    new_ports = [p.lower() for p in _split_csv_tokens(req.port)]
    if old_ports != new_ports:
        diffs.append(f"Port: {existing_enq.get('port') or '—'} → {', '.join(_split_csv_tokens(req.port)) or req.port}")
    if (existing_enq.get("vessel_name") or "").strip().lower() != (req.vessel_name or "").strip().lower():
        diffs.append(f"Vessel: {existing_enq.get('vessel_name') or '—'} → {req.vessel_name or '—'}")
    if (existing_enq.get("eta_from") or "") != (req.eta_from or "") or (existing_enq.get("eta_to") or "") != (req.eta_to or ""):
        diffs.append("ETA window updated")

    return bool(diffs), "; ".join(diffs)


@app.post("/api/enquiries")
def create_enquiry(req: EnquiryCreate, user: dict = Depends(require_auth)):
    curr_u = (req.currency or "USD").strip().upper()
    if curr_u not in SUPPORTED_CURRENCIES:
        raise HTTPException(status_code=400, detail=f"Unsupported currency '{req.currency}'. Use one of: {', '.join(sorted(SUPPORTED_CURRENCIES))}.")
    if float(req.min_qty or 0) < 0 or float(req.max_qty or 0) < 0:
        raise HTTPException(status_code=400, detail="Quantity cannot be negative.")
    for pl in (req.product_lines or []):
        if float(pl.get("min_qty") or 0) < 0 or float(pl.get("max_qty") or 0) < 0:
            raise HTTPException(status_code=400, detail="Fuel line quantity cannot be negative.")
    conn = get_db()
    try:
        cur = conn.cursor()
        owner_l = user["email"].strip().lower()
        cur.execute("SELECT * FROM enquiries WHERE id = %s", (req.id,))
        existing_enq = cur.fetchone()
        if existing_enq and (existing_enq.get("owner_email") or "").strip().lower() != owner_l:
            raise HTTPException(status_code=403, detail="Access denied: you do not own this Enquiry.")
        if req.source_email_id:
            cur.execute("SELECT owner_email FROM emails WHERE id = %s", (req.source_email_id,))
            src_email = cur.fetchone()
            if src_email and (src_email.get("owner_email") or "").strip().lower() != owner_l:
                raise HTTPException(status_code=403, detail="Access denied: you do not own the source email.")

        normalized_port = ", ".join(_split_csv_tokens(req.port)) or (req.port or "").strip()
        lines_to_save = req.product_lines if req.product_lines else [
            {"product": req.fuel_grade, "min_qty": req.min_qty, "max_qty": req.max_qty, "uom": req.uom}
        ]
        now_iso = now_local_iso()

        existing_rfqs_count = 0
        req_changed = False
        diff_summary = ""
        flag_revised_rfq = False
        next_revision_note = (req.revision_note or "").strip()
        next_revised_at = ""
        next_status_on_update = existing_enq.get("status") if existing_enq else "Enquiry"

        if existing_enq:
            cur.execute("SELECT fuel_grade, min_qty, max_qty, uom FROM enquiry_lines WHERE enquiry_id = %s ORDER BY id ASC", (req.id,))
            old_lines = [dict(r) for r in cur.fetchall()]
            if not old_lines and existing_enq.get("product_lines_json"):
                try:
                    old_lines = json.loads(existing_enq["product_lines_json"]) or []
                except Exception:
                    old_lines = []
            req_changed, diff_summary = _summarize_enquiry_requirement_changes(dict(existing_enq), old_lines, req, lines_to_save)
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM rfqs WHERE enquiry_id = %s AND COALESCE(dispatch_status, 'SENT') <> 'FAILED'",
                (req.id,),
            )
            existing_rfqs_count = int((cur.fetchone() or {}).get("cnt") or 0)
            if not next_revision_note:
                next_revision_note = diff_summary
            if req_changed:
                next_revised_at = now_iso
            if req_changed and existing_rfqs_count > 0:
                flag_revised_rfq = True
                if (existing_enq.get("status") or "") not in ("Confirmed", "Confirmed / Stem Fixed"):
                    next_status_on_update = "Revised — Review RFQs"
            else:
                flag_revised_rfq = bool(existing_enq.get("revised_rfq_required"))

        cur.execute(
            """
            INSERT INTO enquiries (
                id, customer_name, contact_name, contact_email, vessel_name, imo, port,
                delivery_location, delivery_type, eta_from, eta_to, etd, fuel_grade,
                min_qty, max_qty, uom, currency, payment_term, remarks, status, source_email_id,
                product_lines_json, revision, revision_note, revised_at, revised_rfq_required,
                priority, enquiry_type, owner_email, created_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'Enquiry', %s, %s, 1, '', '', FALSE, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                customer_name = EXCLUDED.customer_name,
                contact_name = EXCLUDED.contact_name,
                contact_email = EXCLUDED.contact_email,
                vessel_name = EXCLUDED.vessel_name,
                imo = EXCLUDED.imo,
                port = EXCLUDED.port,
                delivery_location = EXCLUDED.delivery_location,
                delivery_type = EXCLUDED.delivery_type,
                eta_from = EXCLUDED.eta_from,
                eta_to = EXCLUDED.eta_to,
                etd = EXCLUDED.etd,
                fuel_grade = EXCLUDED.fuel_grade,
                min_qty = EXCLUDED.min_qty,
                max_qty = EXCLUDED.max_qty,
                uom = EXCLUDED.uom,
                currency = EXCLUDED.currency,
                payment_term = EXCLUDED.payment_term,
                remarks = EXCLUDED.remarks,
                status = %s,
                source_email_id = COALESCE(NULLIF(enquiries.source_email_id, ''), EXCLUDED.source_email_id),
                product_lines_json = EXCLUDED.product_lines_json,
                revision = COALESCE(enquiries.revision, 1) + 1,
                revision_note = CASE WHEN %s <> '' THEN %s ELSE COALESCE(enquiries.revision_note, '') END,
                revised_at = CASE WHEN %s <> '' THEN %s ELSE COALESCE(enquiries.revised_at, '') END,
                revised_rfq_required = %s,
                priority = EXCLUDED.priority,
                enquiry_type = EXCLUDED.enquiry_type,
                offer_sent_at = CASE WHEN %s <> '' AND COALESCE(enquiries.status, '') NOT IN ('Confirmed', 'Confirmed / Stem Fixed') THEN NULL ELSE enquiries.offer_sent_at END
            RETURNING revision
            """,
            (
                req.id,
                req.customer_name,
                req.contact_name,
                req.contact_email,
                req.vessel_name,
                req.imo,
                normalized_port,
                req.delivery_location,
                req.delivery_type,
                req.eta_from,
                req.eta_to,
                req.etd,
                req.fuel_grade,
                req.min_qty,
                req.max_qty,
                req.uom,
                req.currency,
                req.payment_term,
                req.remarks,
                req.source_email_id,
                json.dumps(req.product_lines or []),
                (req.priority or "Normal").strip() or "Normal",
                (req.enquiry_type or "New Bunker Enquiry").strip() or "New Bunker Enquiry",
                owner_l,
                now_iso,
                next_status_on_update or "Enquiry",
                next_revision_note,
                next_revision_note,
                next_revised_at,
                next_revised_at,
                flag_revised_rfq,
                next_revised_at,
            ),
        )
        rev_row = cur.fetchone()
        enq_rev = rev_row["revision"] if rev_row else 1

        # Sync normalized enquiry_lines
        cur.execute("DELETE FROM enquiry_lines WHERE enquiry_id = %s", (req.id,))
        grade_min_map = {}
        for idx, pl in enumerate(lines_to_save):
            grade_val = (pl.get("product") or pl.get("fuel_grade") or req.fuel_grade or "VLSFO").strip()
            if not grade_val:
                continue
            min_v = float(pl.get("min_qty") or req.min_qty or 0)
            max_v = float(pl.get("max_qty") or pl.get("min_qty") or req.max_qty or 0)
            grade_min_map[grade_val.upper()] = min_v
            cur.execute(
                """
                INSERT INTO enquiry_lines (enquiry_id, line_no, fuel_grade, spec, min_qty, max_qty, uom, remarks)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    req.id,
                    idx + 1,
                    grade_val,
                    pl.get("spec") or "",
                    min_v,
                    max_v,
                    pl.get("uom") or req.uom or "MT",
                    pl.get("remarks") or "",
                ),
            )

        # Re-evaluate qty_shortfall on existing supplier quotes against the updated enquiry quantities
        if existing_enq and req_changed:
            cur.execute(
                """
                SELECT sq.id, sq.fuel_grade, sq.offered_qty_mt
                FROM supplier_quotes sq
                JOIN rfqs r ON r.id = sq.rfq_id
                WHERE r.enquiry_id = %s AND sq.offered_qty_mt IS NOT NULL
                """,
                (req.id,),
            )
            for sq_row in cur.fetchall():
                sq_grade = (sq_row.get("fuel_grade") or "").split(",")[0].strip().upper()
                req_min_q = grade_min_map.get(sq_grade, float(req.min_qty or 0))
                new_shortfall = bool(req_min_q > 0 and float(sq_row["offered_qty_mt"]) < req_min_q)
                cur.execute(
                    "UPDATE supplier_quotes SET qty_shortfall = %s WHERE id = %s",
                    (new_shortfall, sq_row["id"]),
                )

        # Dynamically persist new customer, port, or vessel into reference tables
        if req.customer_name and req.customer_name.strip():
            cur.execute(
                """
                INSERT INTO customers (id, name, contact_name, email, payment_term)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (name) DO NOTHING
                """,
                (
                    f"CUS-{int(time.time() * 1000)}",
                    req.customer_name.strip(),
                    req.contact_name or "",
                    req.contact_email or "",
                    req.payment_term or "30 Days",
                ),
            )
        for port_tok in _split_csv_tokens(normalized_port):
            cur.execute(
                "INSERT INTO ports (name) VALUES (%s) ON CONFLICT (name) DO NOTHING",
                (port_tok,),
            )
        if req.imo and req.imo.strip() and req.vessel_name and req.vessel_name.strip():
            cur.execute(
                """
                INSERT INTO vessels (imo, name)
                VALUES (%s, %s)
                ON CONFLICT (imo) DO NOTHING
                """,
                (req.imo.strip(), req.vessel_name.strip()),
            )

        if req.source_email_id:
            cur.execute(
                "UPDATE emails SET status = 'CONVERTED', processed = 1, linked_enquiry_id = %s WHERE id = %s",
                (req.id, req.source_email_id),
            )
        audit_act = "ENQUIRY_REVISED" if existing_enq else "ENQUIRY_SAVED"
        audit_details = (
            f"rev={enq_rev}; rfqs_sent={existing_rfqs_count}; revised_rfq_required={flag_revised_rfq}; {next_revision_note or (req.vessel_name + ' / ' + req.port)}"
            if existing_enq
            else f"rev={enq_rev}; {req.vessel_name} / {req.port} / {req.fuel_grade}"
        )
        log_audit(cur, user["email"], audit_act, req.id, audit_details)
        conn.commit()
        return {
            "status": "updated" if existing_enq else "created",
            "id": req.id,
            "revision": enq_rev,
            "changes_detected": req_changed,
            "revision_note": next_revision_note,
            "existing_rfqs_count": existing_rfqs_count,
            "revised_rfq_required": flag_revised_rfq,
        }
    finally:
        conn.close()


@app.post("/api/enquiries/{enquiry_id}/clear-revised-rfq")
def clear_revised_rfq_flag(enquiry_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        enq = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")
        cur.execute(
            """
            UPDATE enquiries
            SET revised_rfq_required = FALSE,
                status = CASE
                    WHEN status = 'Revised — Review RFQs' THEN
                        CASE
                            WHEN offer_sent_at IS NOT NULL THEN 'Offer Sent to Customer'
                            WHEN cost_price_mt IS NOT NULL THEN 'Cost & Offer Ready'
                            WHEN EXISTS (SELECT 1 FROM supplier_quotes sq JOIN rfqs r ON r.id = sq.rfq_id WHERE r.enquiry_id = %s) THEN 'Quotes Received'
                            WHEN EXISTS (SELECT 1 FROM rfqs r WHERE r.enquiry_id = %s) THEN 'RFQ Sent'
                            ELSE 'Enquiry'
                        END
                    ELSE status
                END
            WHERE id = %s
            """,
            (enquiry_id, enquiry_id, enquiry_id),
        )
        log_audit(cur, user["email"], "ENQUIRY_REVISION_REVIEWED_NO_RESEND", enquiry_id, f"rev={enq.get('revision', 1)}")
        conn.commit()
        return {"status": "cleared", "id": enquiry_id}
    finally:
        conn.close()


@app.delete("/api/enquiries/{enquiry_id}")
def delete_enquiry(enquiry_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        enq_src = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")
        if enq_src and enq_src.get("source_email_id"):
            cur.execute("UPDATE emails SET content_hash = '' WHERE id = %s", (enq_src["source_email_id"],))
        cur.execute("SELECT id FROM rfqs WHERE enquiry_id = %s", (enquiry_id,))
        rfq_ids = [r["id"] for r in cur.fetchall()]
        for rid in rfq_ids:
            cur.execute("DELETE FROM supplier_quotes WHERE rfq_id = %s", (rid,))
            cur.execute("DELETE FROM rfq_lines WHERE rfq_id = %s", (rid,))
            cur.execute("DELETE FROM rfq_suppliers WHERE rfq_id = %s", (rid,))
        cur.execute("DELETE FROM rfqs WHERE enquiry_id = %s", (enquiry_id,))
        cur.execute("DELETE FROM enquiry_lines WHERE enquiry_id = %s", (enquiry_id,))
        cur.execute("DELETE FROM customer_offers WHERE enquiry_id = %s", (enquiry_id,))
        cur.execute("DELETE FROM supplier_confirmations WHERE enquiry_id = %s", (enquiry_id,))
        cur.execute("DELETE FROM enquiries WHERE id = %s", (enquiry_id,))
        log_audit(cur, user["email"], "ENQUIRY_DELETED", enquiry_id)
        conn.commit()
        return {"status": "deleted", "id": enquiry_id}
    finally:
        conn.close()


@app.get("/api/filter-rules")
def read_filter_rules(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        return get_filter_rules(cur)
    finally:
        conn.close()


@app.put("/api/filter-rules")
def update_filter_rules(req: FilterRulesUpdate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        now_iso = now_local_iso()
        cur.execute(
            """
            INSERT INTO email_filter_rules (id, include_keywords, exclude_keywords, exclude_senders, updated_at)
            VALUES (1, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                include_keywords = EXCLUDED.include_keywords,
                exclude_keywords = EXCLUDED.exclude_keywords,
                exclude_senders = EXCLUDED.exclude_senders,
                updated_at = EXCLUDED.updated_at
            """,
            (req.include_keywords, req.exclude_keywords, req.exclude_senders, now_iso),
        )
        log_audit(cur, user["email"], "FILTER_RULES_UPDATED", "1")
        conn.commit()
        return get_filter_rules(cur)
    finally:
        conn.close()


@app.post("/api/emails/cleanup")
def cleanup_unrelated_emails(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        rules = get_filter_rules(cur)
        cur.execute(
            "SELECT id, sender_email, subject, body FROM emails WHERE status = 'MATCHED' AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)",
            (user["email"],),
        )
        rows = cur.fetchall()
        ignored_ids = [
            r["id"]
            for r in rows
            if not is_relevant_bunker_email(r["sender_email"], r["subject"], r["body"], rules)
        ]
        for eid in ignored_ids:
            cur.execute("UPDATE emails SET status = 'IGNORED', processed = 1 WHERE id = %s", (eid,))
        log_audit(cur, user["email"], "EMAILS_CLEANUP", "", f"ignored={len(ignored_ids)}")
        conn.commit()
        return {"status": "cleaned", "ignored_count": len(ignored_ids), "checked": len(rows)}
    finally:
        conn.close()


@app.post("/api/drafts")
def save_draft(req: DraftCreate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        owner_l = user["email"].strip().lower()
        cur.execute("SELECT owner_email FROM drafts WHERE id = %s", (req.id,))
        existing_d = cur.fetchone()
        if existing_d and (existing_d.get("owner_email") or "").strip().lower() != owner_l:
            raise HTTPException(status_code=403, detail="Access denied: you do not own this Draft.")
        now_iso = now_local_iso()
        payload_str = json.dumps(
            {
                "form": req.form,
                "productRows": req.productRows,
                "updatedAt": req.updatedAt or now_iso,
            }
        )
        cur.execute(
            """
            INSERT INTO drafts (id, payload_json, owner_email, updated_at)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                payload_json = EXCLUDED.payload_json,
                updated_at = EXCLUDED.updated_at
            """,
            (req.id, payload_str, owner_l, now_iso),
        )
        conn.commit()
        return {"status": "saved", "id": req.id}
    finally:
        conn.close()


@app.delete("/api/drafts/{draft_id}")
def delete_draft(draft_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        _assert_record_owner(cur, "drafts", draft_id, user["email"], "Draft")
        cur.execute("DELETE FROM drafts WHERE id = %s", (draft_id,))
        conn.commit()
        return {"status": "deleted", "id": draft_id}
    finally:
        conn.close()


@app.post("/api/vessels")
def add_vessel(req: VesselCreate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO vessels (imo, name, call_sign, grt, flag, vessel_type, owner, manager)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (imo) DO UPDATE SET
                name = EXCLUDED.name,
                call_sign = EXCLUDED.call_sign,
                grt = EXCLUDED.grt,
                flag = EXCLUDED.flag,
                vessel_type = EXCLUDED.vessel_type,
                owner = EXCLUDED.owner,
                manager = EXCLUDED.manager
            """,
            (req.imo, req.name, req.call_sign, req.grt, req.flag, req.vessel_type, req.owner, req.manager),
        )
        conn.commit()
        return {"status": "saved", "imo": req.imo}
    finally:
        conn.close()


@app.post("/api/customers")
def add_customer(req: CustomerCreate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cid = req.id or f"CUS-{int(time.time() * 1000)}"
        cur.execute(
            """
            INSERT INTO customers (id, name, contact_name, email, payment_term)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (name) DO UPDATE SET
                contact_name = EXCLUDED.contact_name,
                email = EXCLUDED.email,
                payment_term = EXCLUDED.payment_term
            """,
            (cid, req.name, req.contact_name, req.email, req.payment_term),
        )
        log_audit(cur, user["email"], "CUSTOMER_SAVED", cid, req.name)
        conn.commit()
        return {"status": "saved", "name": req.name}
    finally:
        conn.close()


@app.delete("/api/customers/{customer_id}")
def delete_customer(customer_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM customers WHERE id = %s", (customer_id,))
        log_audit(cur, user["email"], "CUSTOMER_DELETED", customer_id)
        conn.commit()
        return {"status": "deleted", "id": customer_id}
    finally:
        conn.close()


@app.post("/api/ports")
def add_port(req: PortCreate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO ports (name, country)
            VALUES (%s, %s)
            ON CONFLICT (name) DO UPDATE SET country = EXCLUDED.country
            """,
            (req.name, req.country),
        )
        conn.commit()
        return {"status": "saved", "name": req.name}
    finally:
        conn.close()


EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")


def _is_valid_email(addr: Optional[str]) -> bool:
    return bool(addr and EMAIL_RE.match(addr.strip()))


def _split_csv_tokens(raw: Optional[str]) -> list:
    return [tok.strip() for tok in (raw or "").split(",") if tok and tok.strip()]


def _match_suppliers_for_enquiry(cur, enq: dict, target_port: Optional[str] = None) -> dict:
    req_port_raw = (target_port if target_port is not None else (enq.get("port") or "")).strip()
    req_ports = _split_csv_tokens(req_port_raw)
    req_ports_l = [p.lower() for p in req_ports]
    cur.execute("SELECT fuel_grade FROM enquiry_lines WHERE enquiry_id = %s ORDER BY id ASC", (enq["id"],))
    line_rows = cur.fetchall()
    req_grades = []
    if line_rows:
        for lr in line_rows:
            g = (lr.get("fuel_grade") or "").strip().upper()
            if g and g not in req_grades:
                req_grades.append(g)
    if not req_grades and enq.get("product_lines_json"):
        try:
            for pl in json.loads(enq["product_lines_json"]):
                g = (pl.get("product") or pl.get("fuel_grade") or "").strip().upper()
                if g and g not in req_grades:
                    req_grades.append(g)
        except Exception:
            pass
    if not req_grades:
        for g in _split_csv_tokens(enq.get("fuel_grade")):
            gu = g.upper()
            if gu not in req_grades:
                req_grades.append(gu)

    cur.execute("SELECT * FROM suppliers ORDER BY name ASC")
    all_sups = [dict(r) for r in cur.fetchall()]
    results = []
    for sup in all_sups:
        sup_email = (sup.get("email") or "").strip()
        valid_email = _is_valid_email(sup_email)
        sup_ports = _split_csv_tokens(sup.get("ports"))
        sup_ports_l = [p.lower() for p in sup_ports]
        sup_grades = [g.upper() for g in _split_csv_tokens(sup.get("fuel_grades"))]

        matched_ports = [p for p in req_ports if p.lower() in sup_ports_l]
        missing_ports = [p for p in req_ports if p.lower() not in sup_ports_l]
        port_match = True if not req_ports_l else len(matched_ports) > 0
        matched_grades = [g for g in req_grades if g in sup_grades]
        missing_grades = [g for g in req_grades if g not in sup_grades]
        ports_label = ", ".join(matched_ports) if matched_ports else (req_port_raw or "port")

        if not valid_email:
            match_level = "MISMATCH"
            match_reason = "Invalid or missing supplier email — cannot dispatch RFQ"
        elif not port_match:
            match_level = "MISMATCH"
            ports_disp = ", ".join(sup_ports) if sup_ports else "none"
            match_reason = f"Port mismatch ({req_port_raw} required; supports {ports_disp})"
        elif req_grades and not matched_grades:
            match_level = "MISMATCH"
            grades_disp = ", ".join(sup_grades) if sup_grades else "none"
            match_reason = f"Grade mismatch (needs {', '.join(req_grades)}; supplies {grades_disp})"
        elif missing_grades:
            match_level = "PARTIAL"
            match_reason = f"Matches {ports_label} • Supplies {', '.join(matched_grades)} (missing {', '.join(missing_grades)})"
        else:
            match_level = "FULL"
            match_reason = f"Matches {ports_label} & all grades ({', '.join(matched_grades) or 'any'})"

        results.append({
            **sup,
            "valid_email": valid_email,
            "port_match": port_match,
            "matched_ports": matched_ports,
            "missing_ports": missing_ports,
            "matched_grades": matched_grades,
            "missing_grades": missing_grades,
            "match_level": match_level,
            "recommended": valid_email and match_level in ("FULL", "PARTIAL"),
            "match_reason": match_reason,
        })

    rank = {"FULL": 0, "PARTIAL": 1, "MISMATCH": 2}
    results.sort(key=lambda item: (rank.get(item["match_level"], 3), -len(item.get("matched_ports") or []), -len(item["matched_grades"]), (item.get("name") or "").lower()))
    return {
        "enquiry_id": enq["id"],
        "required_port": req_port_raw,
        "required_ports": req_ports,
        "required_grades": req_grades,
        "suppliers": results,
    }


@app.post("/api/suppliers")
def add_supplier(req: SupplierCreate, user: dict = Depends(require_auth)):
    name_clean = (req.name or "").strip()
    email_clean = (req.email or "").strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Supplier name is required.")
    if not _is_valid_email(email_clean):
        raise HTTPException(status_code=400, detail="Enter a valid supplier email address (e.g. name@company.com).")

    grades_clean = ", ".join(g.upper() for g in _split_csv_tokens(req.fuel_grades)) or "VLSFO"
    ports_clean = ", ".join(_split_csv_tokens(req.ports))

    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id FROM suppliers WHERE id = %s", (req.id,))
        existing_by_id = cur.fetchone()
        if existing_by_id:
            cur.execute(
                """
                SELECT id, name, email FROM suppliers
                WHERE id <> %s AND (LOWER(email) = LOWER(%s) OR LOWER(name) = LOWER(%s))
                LIMIT 1
                """,
                (req.id, email_clean, name_clean),
            )
            conflict = cur.fetchone()
            if conflict:
                raise HTTPException(
                    status_code=409,
                    detail=f"Duplicate supplier: '{conflict['name']}' ({conflict['email']}) already uses that name or email.",
                )
            cur.execute(
                """
                UPDATE suppliers
                SET name = %s, contact_person = %s, email = %s, fuel_grades = %s, ports = %s, phone = %s, default_margin = %s, status = 'Active'
                WHERE id = %s
                """,
                (name_clean, (req.contact_person or "").strip(), email_clean, grades_clean, ports_clean, (req.phone or "").strip(), float(req.default_margin or 0.0), req.id),
            )
            saved_id = req.id
        else:
            cur.execute(
                """
                SELECT id, name, email FROM suppliers
                WHERE LOWER(email) = LOWER(%s) OR LOWER(name) = LOWER(%s)
                LIMIT 1
                """,
                (email_clean, name_clean),
            )
            duplicate = cur.fetchone()
            if duplicate:
                raise HTTPException(
                    status_code=409,
                    detail=f"Duplicate supplier: '{duplicate['name']}' ({duplicate['email']}) already exists. Use Edit to update it.",
                )
            cur.execute(
                """
                INSERT INTO suppliers (id, name, contact_person, email, fuel_grades, ports, phone, default_margin, status)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'Active')
                """,
                (req.id, name_clean, (req.contact_person or "").strip(), email_clean, grades_clean, ports_clean, (req.phone or "").strip(), float(req.default_margin or 0.0)),
            )
            saved_id = req.id
        log_audit(cur, user["email"], "SUPPLIER_SAVED", saved_id, f"{name_clean} ({email_clean})")
        conn.commit()
        return {"status": "saved", "id": saved_id, "name": name_clean, "email": email_clean, "fuel_grades": grades_clean, "ports": ports_clean}
    finally:
        conn.close()


@app.get("/api/enquiries/{enquiry_id}/matching-suppliers")
def get_matching_suppliers_for_enquiry(enquiry_id: str, port: Optional[str] = None, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        enq = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")
        return _match_suppliers_for_enquiry(cur, enq, target_port=port)
    finally:
        conn.close()


@app.patch("/api/suppliers/{supplier_id}/margin")
def update_supplier_margin(supplier_id: str, req: SupplierMarginUpdate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("UPDATE suppliers SET default_margin = %s WHERE id = %s", (float(req.default_margin or 0.0), supplier_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Supplier not found")
        log_audit(cur, user["email"], "SUPPLIER_MARGIN_UPDATED", supplier_id, f"default_margin={req.default_margin}")
        conn.commit()
        return {"status": "updated", "id": supplier_id, "default_margin": float(req.default_margin or 0.0)}
    finally:
        conn.close()


@app.delete("/api/suppliers/{supplier_id}")
def delete_supplier(supplier_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, name, email FROM suppliers WHERE id = %s", (supplier_id,))
        sup = cur.fetchone()
        if not sup:
            raise HTTPException(status_code=404, detail="Supplier not found")
        cur.execute("SELECT COUNT(*) AS cnt FROM rfq_suppliers WHERE LOWER(supplier_email) = LOWER(%s)", (sup.get("email") or "",))
        hist_cnt = int((cur.fetchone() or {}).get("cnt") or 0)
        cur.execute("DELETE FROM suppliers WHERE id = %s", (supplier_id,))
        log_audit(cur, user["email"], "SUPPLIER_DELETED", supplier_id, f"{sup.get('name')} (historical_rfqs={hist_cnt})")
        conn.commit()
        return {"status": "deleted", "id": supplier_id, "historical_rfqs": hist_cnt}
    finally:
        conn.close()


def _dispatch_rfq_emails_smtp(recipient_pairs: list, subject: str, body: str, mailbox_cfg: Optional[dict] = None):
    """Send one isolated SMTP email per supplier with its unique Message-ID using the active user's mailbox."""
    if not recipient_pairs:
        return False, "SKIPPED", "No supplier recipients"
    cfg = mailbox_cfg or {
        "mailbox_email": GMAIL_USER,
        "mailbox_password": GMAIL_APP_PASSWORD,
        "smtp_host": "smtp.gmail.com",
        "smtp_port": 465,
        "configured": bool(GMAIL_APP_PASSWORD and "YOUR_16_CHAR" not in GMAIL_APP_PASSWORD),
    }
    if not cfg.get("configured"):
        return False, "NOT_CONFIGURED", f"SMTP credentials not configured for {cfg.get('mailbox_email') or 'active user'}"
    try:
        smtp_host = cfg.get("smtp_host") or "smtp.gmail.com"
        smtp_port = int(cfg.get("smtp_port") or 465)
        sender_addr = cfg["mailbox_email"]
        if smtp_port == 465:
            server_cm = smtplib.SMTP_SSL(smtp_host, 465, timeout=15)
        else:
            server_cm = smtplib.SMTP(smtp_host, smtp_port, timeout=15)
        with server_cm as server:
            if smtp_port != 465:
                server.starttls()
            server.login(sender_addr, cfg["mailbox_password"])
            for sup_email, smtp_msg_id in recipient_pairs:
                msg = MIMEMultipart()
                msg["From"] = sender_addr
                msg["To"] = sup_email
                msg["Subject"] = subject
                if smtp_msg_id:
                    msg["Message-ID"] = smtp_msg_id
                msg.attach(MIMEText(body, "plain"))
                server.sendmail(sender_addr, [sup_email], msg.as_string())
        return True, "SENT", None
    except Exception as exc:
        return False, "FAILED", str(exc)


@app.post("/api/rfqs/send")
def send_real_rfq_email(req: SendRfqRequest, user: dict = Depends(require_auth)):
    if not req.suppliers:
        raise HTTPException(status_code=400, detail="Select at least one supplier with a valid email address before dispatching an RFQ.")
    # Validate and deduplicate suppliers by email so invalid recipients cannot trigger an RFQ
    unique_suppliers = []
    seen_emails = set()
    for s in req.suppliers:
        em = (s.get("email") or "").strip()
        if not _is_valid_email(em):
            raise HTTPException(
                status_code=400,
                detail=f"Cannot dispatch RFQ: supplier '{s.get('name') or 'Unknown'}' does not have a valid email address ('{em}').",
            )
        if em.lower() not in seen_emails:
            seen_emails.add(em.lower())
            unique_suppliers.append({"name": s.get("name") or em, "email": em})
    if not unique_suppliers:
        raise HTTPException(status_code=400, detail="No valid supplier recipients supplied for RFQ dispatch.")

    conn = get_db()
    recipient_pairs = []
    try:
        cur = conn.cursor()
        now_dt = datetime.now().astimezone()
        now_iso = now_dt.isoformat(timespec="seconds")

        owner_l = user["email"].strip().lower()
        cur.execute("SELECT owner_email FROM rfqs WHERE id = %s", (req.rfq_id,))
        existing_rfq = cur.fetchone()
        if existing_rfq and (existing_rfq.get("owner_email") or "").strip().lower() != owner_l:
            raise HTTPException(status_code=403, detail="Access denied: you do not own this RFQ.")

        enq_rev = 1
        enq_ports_list = []
        target_port = (req.port or "").strip()
        if req.enquiry_id:
            erow = _assert_record_owner(cur, "enquiries", req.enquiry_id, user["email"], "Enquiry")
            if erow and erow.get("revision"):
                enq_rev = int(erow["revision"])
            if erow:
                enq_ports_list = _split_csv_tokens(erow.get("port"))

        # Prevent sending duplicate/another RFQ mail when every requested grade for (enquiry, revision, port) was already sent
        if req.enquiry_id and seen_emails:
            req_grades_upper = {g.strip().upper() for g in _split_csv_tokens(req.fuel_grade) if g.strip()} or {"VLSFO"}
            cur.execute(
                """
                SELECT id, fuel_grade FROM rfqs
                WHERE enquiry_id = %s
                  AND COALESCE(enquiry_revision, 1) = %s
                  AND LOWER(TRIM(COALESCE(port, ''))) = LOWER(TRIM(%s))
                  AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)
                  AND COALESCE(dispatch_status, 'SENT') <> 'FAILED'
                ORDER BY created_at DESC
                """,
                (req.enquiry_id, enq_rev, target_port, owner_l),
            )
            covered_by_email = {}
            for er in cur.fetchall():
                er_grades = {
                    g.strip().upper()
                    for g in _get_rfq_requested_grades(cur, er["id"], er.get("fuel_grade") or "")
                    if g.strip()
                }
                if not er_grades:
                    er_grades = {(er.get("fuel_grade") or "VLSFO").strip().upper()}
                cur.execute("SELECT supplier_email FROM rfq_suppliers WHERE rfq_id = %s", (er["id"],))
                for sr in cur.fetchall():
                    em_l = (sr["supplier_email"] or "").strip().lower()
                    if not em_l:
                        continue
                    entry = covered_by_email.setdefault(em_l, {"grades": set(), "rfq_id": er["id"]})
                    entry["grades"].update(er_grades)
            already_sent_map = {
                em_l: entry["rfq_id"]
                for em_l, entry in covered_by_email.items()
                if req_grades_upper.issubset(entry["grades"])
            }
            new_suppliers = [s for s in unique_suppliers if s["email"].lower() not in already_sent_map]
            if not new_suppliers:
                existing_rfq_id = next(iter(already_sent_map.values()), "")
                return {
                    "status": "already_sent",
                    "duplicate_prevented": True,
                    "smtp_sent": False,
                    "rfq_id": existing_rfq_id,
                    "recipients": [s["email"] for s in unique_suppliers],
                }
            unique_suppliers = new_suppliers
            seen_emails = {s["email"].lower() for s in unique_suppliers}

        cur.execute(
            """
            INSERT INTO rfqs (id, enquiry_id, vessel_name, imo, port, fuel_grade, min_qty, max_qty, uom, status, enquiry_revision, dispatch_status, dispatch_error, subject, body, owner_email, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'Awaiting Reply', %s, 'PENDING', '', %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                enquiry_id = EXCLUDED.enquiry_id,
                vessel_name = EXCLUDED.vessel_name,
                imo = EXCLUDED.imo,
                port = EXCLUDED.port,
                fuel_grade = EXCLUDED.fuel_grade,
                min_qty = EXCLUDED.min_qty,
                max_qty = EXCLUDED.max_qty,
                uom = EXCLUDED.uom,
                status = 'Awaiting Reply',
                enquiry_revision = EXCLUDED.enquiry_revision,
                dispatch_status = 'PENDING',
                dispatch_error = '',
                subject = EXCLUDED.subject,
                body = EXCLUDED.body
            """,
            (req.rfq_id, req.enquiry_id, req.vessel_name, req.imo, req.port, req.fuel_grade, req.min_qty, req.max_qty, req.uom, enq_rev, req.subject, req.body, owner_l, now_iso),
        )

        cur.execute("DELETE FROM rfq_suppliers WHERE rfq_id = %s", (req.rfq_id,))
        ts_nonce = int(time.time() * 1000)
        for idx, s in enumerate(unique_suppliers):
            smtp_msg_id = f"<{req.rfq_id}.{idx + 1}.{ts_nonce}@maritimedesk.local>"
            cur.execute(
                "INSERT INTO rfq_suppliers (rfq_id, supplier_name, supplier_email, smtp_message_id) VALUES (%s, %s, %s, %s)",
                (req.rfq_id, s["name"], s["email"], smtp_msg_id),
            )
            recipient_pairs.append((s["email"], smtp_msg_id))

        # Populate normalized rfq_lines preserving per-grade min_qty / max_qty / uom from enquiry_lines
        cur.execute("DELETE FROM rfq_lines WHERE rfq_id = %s", (req.rfq_id,))
        enq_line_map = {}
        if req.enquiry_id:
            cur.execute("SELECT id, fuel_grade, min_qty, max_qty, uom FROM enquiry_lines WHERE enquiry_id = %s ORDER BY id ASC", (req.enquiry_id,))
            for er in cur.fetchall():
                enq_line_map[(er["fuel_grade"] or "").strip().upper()] = er
        grades = [g.strip() for g in (req.fuel_grade or "VLSFO").split(",") if g.strip()] or ["VLSFO"]
        for g_name in grades:
            el = enq_line_map.get(g_name.upper())
            cur.execute(
                """
                INSERT INTO rfq_lines (rfq_id, enquiry_line_id, fuel_grade, min_qty, max_qty, uom)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                (
                    req.rfq_id,
                    el["id"] if el else None,
                    g_name,
                    float(el["min_qty"] if el and el.get("min_qty") is not None else (req.min_qty or 0)),
                    float(el["max_qty"] if el and el.get("max_qty") is not None else (req.max_qty or 0)),
                    (el["uom"] if el and el.get("uom") else None) or req.uom or "MT",
                ),
            )

        if req.enquiry_id:
            cur.execute(
                """
                SELECT DISTINCT LOWER(TRIM(COALESCE(port, ''))) AS sent_port
                FROM rfqs
                WHERE enquiry_id = %s
                  AND COALESCE(enquiry_revision, 1) = %s
                  AND COALESCE(dispatch_status, 'SENT') <> 'FAILED'
                """,
                (req.enquiry_id, enq_rev),
            )
            sent_ports_rev = {r["sent_port"] for r in cur.fetchall() if r.get("sent_port")}
            all_ports_covered = (
                len(enq_ports_list) <= 1
                or all(p.lower() in sent_ports_rev for p in enq_ports_list)
            )
            cur.execute(
                """
                UPDATE enquiries
                SET revised_rfq_required = CASE WHEN %s THEN FALSE ELSE revised_rfq_required END,
                    status = CASE
                        WHEN status IN ('Enquiry', 'CREATED', 'Revision Requested', 'Revised — Review RFQs') THEN 'RFQ Sent'
                        ELSE status
                    END
                WHERE id = %s
                """,
                (all_ports_covered, req.enquiry_id),
            )

        mailbox_cfg = get_mailbox_config(cur, user["email"])
        conn.commit()
    finally:
        conn.close()

    smtp_sent, dispatch_status, smtp_error = _dispatch_rfq_emails_smtp(recipient_pairs, req.subject, req.body, mailbox_cfg)

    conn2 = get_db()
    try:
        cur2 = conn2.cursor()
        cur2.execute(
            "UPDATE rfqs SET dispatch_status = %s, dispatch_error = %s WHERE id = %s",
            (dispatch_status, smtp_error or "", req.rfq_id),
        )
        log_audit(cur2, user["email"], "RFQ_SENT", req.rfq_id, f"status={dispatch_status}; rev={enq_rev}; recipients={len(recipient_pairs)}")
        conn2.commit()
    finally:
        conn2.close()

    return {
        "status": "sent",
        "smtp_sent": smtp_sent,
        "dispatch_status": dispatch_status,
        "smtp_error": smtp_error,
        "rfq_id": req.rfq_id,
        "enquiry_revision": enq_rev,
        "recipients": [p[0] for p in recipient_pairs],
    }


@app.post("/api/rfqs/{rfq_id}/retry-send")
def retry_rfq_send(rfq_id: str, req: Optional[RetryRfqRequest] = None, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        rfq = _assert_record_owner(cur, "rfqs", rfq_id, user["email"], "RFQ")
        cur.execute("SELECT supplier_email, smtp_message_id FROM rfq_suppliers WHERE rfq_id = %s", (rfq_id,))
        rows = cur.fetchall()
        ts_nonce = int(time.time() * 1000)
        recipient_pairs = []
        for idx, row in enumerate(rows):
            em = (row.get("supplier_email") or "").strip()
            if not em:
                continue
            mid = row.get("smtp_message_id") or f"<{rfq_id}.R{idx + 1}.{ts_nonce}@maritimedesk.local>"
            if not row.get("smtp_message_id"):
                cur.execute(
                    "UPDATE rfq_suppliers SET smtp_message_id = %s WHERE rfq_id = %s AND supplier_email = %s",
                    (mid, rfq_id, em),
                )
            recipient_pairs.append((em, mid))

        subject = (req.subject if req and req.subject else None) or f"RFQ {rfq_id} - {rfq['vessel_name']} ({rfq['port']}) - {rfq['fuel_grade']}"
        body = (req.body if req and req.body else None) or (
            f"Dear Bunker Desk,\n\nPlease provide your best bunker quotation for:\n"
            f"RFQ Ref: {rfq_id}\nVessel: {rfq['vessel_name']} (IMO {rfq.get('imo') or 'TBA'})\n"
            f"Port: {rfq['port']}\nGrade: {rfq['fuel_grade']}\n"
            f"Quantity: {rfq['min_qty']}-{rfq['max_qty']} {rfq['uom']}\n\nBest regards,\nMaritime Desk"
        )
        mailbox_cfg = get_mailbox_config(cur, user["email"])
        conn.commit()
    finally:
        conn.close()

    smtp_sent, dispatch_status, smtp_error = _dispatch_rfq_emails_smtp(recipient_pairs, subject, body, mailbox_cfg)
    conn2 = get_db()
    try:
        cur2 = conn2.cursor()
        cur2.execute(
            "UPDATE rfqs SET dispatch_status = %s, dispatch_error = %s WHERE id = %s",
            (dispatch_status, smtp_error or "", rfq_id),
        )
        log_audit(cur2, user["email"], "RFQ_RETRY_SEND", rfq_id, f"status={dispatch_status}")
        conn2.commit()
    finally:
        conn2.close()

    return {
        "status": "retried",
        "smtp_sent": smtp_sent,
        "dispatch_status": dispatch_status,
        "smtp_error": smtp_error,
        "rfq_id": rfq_id,
        "recipients": [p[0] for p in recipient_pairs],
    }


def _get_rfq_requested_grades(cur, rfq_id: str, fallback_fuel_grade: str = "") -> List[str]:
    cur.execute("SELECT fuel_grade FROM rfq_lines WHERE rfq_id = %s ORDER BY id ASC", (rfq_id,))
    grades = []
    seen = set()
    for row in cur.fetchall():
        g = (row.get("fuel_grade") or "").strip().upper()
        if g and g not in seen:
            seen.add(g)
            grades.append(g)
    if not grades and fallback_fuel_grade:
        for tok in _split_csv_tokens(fallback_fuel_grade):
            g = tok.strip().upper()
            if g and g not in seen:
                seen.add(g)
                grades.append(g)
    return grades


def _reconcile_rfq_quote_coverage(cur, rfq_id: Optional[str]):
    """Update rfqs.status based on whether all requested grades have received quotes or acceptance."""
    if not rfq_id:
        return
    cur.execute("SELECT fuel_grade FROM rfqs WHERE id = %s", (rfq_id,))
    rfq_row = cur.fetchone()
    if not rfq_row:
        return
    req_grades = _get_rfq_requested_grades(cur, rfq_id, rfq_row.get("fuel_grade") or "")
    req_set = set(req_grades)

    cur.execute(
        """
        SELECT fuel_grade, quoted_price_mt, status
        FROM supplier_quotes
        WHERE rfq_id = %s
          AND COALESCE(is_latest, TRUE) = TRUE
          AND COALESCE(status, '') <> 'Withdrawn'
        """,
        (rfq_id,),
    )
    rows = cur.fetchall()
    quoted_grades = set()
    accepted_grades = set()
    has_any_reply = False
    for r in rows:
        has_any_reply = True
        g = (r.get("fuel_grade") or "").split(",")[0].strip().upper()
        if req_set and g not in req_set:
            continue
        if float(r.get("quoted_price_mt") or 0) > 0:
            quoted_grades.add(g)
        if r.get("status") == "ACCEPTED":
            accepted_grades.add(g)

    if req_grades and all(g in accepted_grades for g in req_grades):
        next_rfq_status = "Completed"
    elif not has_any_reply and not quoted_grades:
        next_rfq_status = "Awaiting Reply"
    elif req_grades and any(g not in quoted_grades for g in req_grades):
        next_rfq_status = "Partially Quoted"
    else:
        next_rfq_status = "Reply Received"

    cur.execute("UPDATE rfqs SET status = %s WHERE id = %s", (next_rfq_status, rfq_id))


def _reconcile_enquiry_after_rfq_or_quote_change(cur, enquiry_id: Optional[str]):
    if not enquiry_id:
        return
    cur.execute(
        """
        SELECT sq.supplier_name, sq.fuel_grade, sq.quoted_price_mt, sq.currency,
               sq.selling_price_mt, e.currency AS enquiry_currency
        FROM supplier_quotes sq
        JOIN rfqs r ON r.id = sq.rfq_id
        JOIN enquiries e ON e.id = r.enquiry_id
        WHERE r.enquiry_id = %s AND sq.status = 'ACCEPTED'
        ORDER BY sq.received_at ASC
        """,
        (enquiry_id,),
    )
    accepted_rows = cur.fetchall()
    if accepted_rows:
        unique_suppliers = []
        for row in accepted_rows:
            sname = row["supplier_name"]
            if sname and sname not in unique_suppliers:
                unique_suppliers.append(sname)
        primary = accepted_rows[0]
        cur.execute(
            """
            UPDATE enquiries
            SET winning_supplier = %s,
                cost_price_mt = %s,
                selling_price_mt = %s,
                status = CASE WHEN offer_sent_at IS NOT NULL THEN status ELSE 'Cost & Offer Ready' END
            WHERE id = %s
            """,
            (
                ", ".join(unique_suppliers),
                _convert_currency_amount(
                    float(primary["quoted_price_mt"] or 0.0),
                    primary.get("currency") or "USD",
                    primary.get("enquiry_currency") or "USD",
                ),
                primary["selling_price_mt"],
                enquiry_id,
            ),
        )
        return

    cur.execute("SELECT COUNT(*) AS cnt FROM rfqs WHERE enquiry_id = %s", (enquiry_id,))
    rfq_cnt = cur.fetchone()["cnt"]
    next_status = "RFQ Sent" if rfq_cnt > 0 else "Enquiry"
    cur.execute(
        """
        UPDATE enquiries
        SET winning_supplier = NULL,
            cost_price_mt = NULL,
            selling_price_mt = NULL,
            status = CASE WHEN offer_sent_at IS NOT NULL THEN status ELSE %s END
        WHERE id = %s
        """,
        (next_status, enquiry_id),
    )


@app.delete("/api/rfqs/{rfq_id}")
def delete_rfq(rfq_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        rfq_row = _assert_record_owner(cur, "rfqs", rfq_id, user["email"], "RFQ")
        enquiry_id = rfq_row["enquiry_id"] if rfq_row else None
        cur.execute("DELETE FROM supplier_quotes WHERE rfq_id = %s", (rfq_id,))
        cur.execute("DELETE FROM rfq_lines WHERE rfq_id = %s", (rfq_id,))
        cur.execute("DELETE FROM rfq_suppliers WHERE rfq_id = %s", (rfq_id,))
        cur.execute("DELETE FROM rfqs WHERE id = %s", (rfq_id,))
        _reconcile_enquiry_after_rfq_or_quote_change(cur, enquiry_id)
        log_audit(cur, user["email"], "RFQ_DELETED", rfq_id)
        conn.commit()
        return {"status": "deleted", "id": rfq_id}
    finally:
        conn.close()


@app.patch("/api/quotes/{quote_id}")
def update_quote_details(quote_id: str, req: QuoteDetailsUpdate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        q = _assert_record_owner(cur, "supplier_quotes", quote_id, user["email"], "Quote")

        old_rfq_id = q["rfq_id"]
        target_rfq_id = old_rfq_id
        if req.rfq_id and req.rfq_id != old_rfq_id:
            _assert_record_owner(cur, "rfqs", req.rfq_id, user["email"], "RFQ")
            target_rfq_id = req.rfq_id

        new_price = req.quoted_price_mt if req.quoted_price_mt is not None else q["quoted_price_mt"]
        new_currency = (req.currency if req.currency is not None else (q.get("currency") or "USD")).strip().upper()
        if new_currency not in SUPPORTED_CURRENCIES:
            raise HTTPException(status_code=400, detail=f"Unsupported currency '{new_currency}'. Use one of: {', '.join(sorted(SUPPORTED_CURRENCIES))}.")
        new_grade = (req.fuel_grade if req.fuel_grade is not None else (q.get("fuel_grade") or "VLSFO")).strip().upper() or "VLSFO"
        new_validity = req.validity if req.validity is not None else (q["validity"] or "")
        new_terms = req.terms if req.terms is not None else (q["terms"] or "")
        new_margin = req.margin_per_mt if req.margin_per_mt is not None else (q["margin_per_mt"] or 0.0)
        new_qty = req.offered_qty_mt if req.offered_qty_mt is not None else q.get("offered_qty_mt")
        if new_qty is not None and float(new_qty) < 0:
            raise HTTPException(status_code=400, detail="Offered quantity cannot be negative.")
        new_reviewed = req.reviewed if req.reviewed is not None else bool(q.get("reviewed"))

        cur.execute("SELECT fuel_grade, min_qty, enquiry_id FROM rfqs WHERE id = %s", (target_rfq_id,))
        rfq_info = cur.fetchone()
        enquiry_currency = new_currency
        expected_grades = {g.upper() for g in _split_csv_tokens(rfq_info.get("fuel_grade") if rfq_info else "")}
        req_min = float(rfq_info["min_qty"] or 0) if rfq_info else 0.0
        if rfq_info and rfq_info.get("enquiry_id"):
            cur.execute("SELECT fuel_grade, product_lines_json, currency FROM enquiries WHERE id = %s", (rfq_info["enquiry_id"],))
            enq_row = cur.fetchone()
            if enq_row:
                enquiry_currency = (enq_row.get("currency") or "USD").strip().upper()
                for g in _split_csv_tokens(enq_row.get("fuel_grade")):
                    expected_grades.add(g.upper())
                if enq_row.get("product_lines_json"):
                    try:
                        q_grade = new_grade.split(",")[0].strip().upper()
                        for pl in json.loads(enq_row["product_lines_json"]):
                            pg = (pl.get("product") or "").strip().upper()
                            if pg:
                                expected_grades.add(pg)
                            if pg == q_grade and pl.get("min_qty"):
                                req_min = float(pl["min_qty"])
                    except Exception:
                        pass
        new_selling = round(
            _convert_currency_amount(float(new_price or 0.0), new_currency, enquiry_currency) + float(new_margin or 0.0),
            4,
        )

        wrong_grade_now = bool(expected_grades and new_grade.split(",")[0].strip().upper() not in expected_grades)
        raw_att = q.get("attachment_summary") or ""
        att_parts = [p.strip() for p in raw_att.split(";") if p.strip() and not p.strip().lower().startswith("grade mismatch:")]
        if wrong_grade_now:
            att_parts.append(f"Grade mismatch: replied {new_grade.split(',')[0].strip().upper()}, RFQ asked {', '.join(sorted(expected_grades))}")
        new_att_summary = "; ".join(att_parts)
        new_ambiguous = True if wrong_grade_now else (False if (req.rfq_id or new_reviewed) else bool(q.get("ambiguous_rfq")))
        if wrong_grade_now:
            new_reviewed = False

        new_shortfall = bool(q.get("qty_shortfall"))
        if new_qty is not None:
            new_shortfall = bool(req_min > 0 and float(new_qty) < req_min)

        cur.execute(
            """
            UPDATE supplier_quotes
            SET rfq_id = %s,
                fuel_grade = %s,
                quoted_price_mt = %s,
                currency = %s,
                validity = %s,
                terms = %s,
                margin_per_mt = %s,
                selling_price_mt = %s,
                offered_qty_mt = %s,
                qty_shortfall = %s,
                attachment_summary = %s,
                reviewed = %s,
                ambiguous_rfq = %s
            WHERE id = %s
            """,
            (target_rfq_id, new_grade, new_price, new_currency, new_validity, new_terms, new_margin, new_selling, new_qty, new_shortfall, new_att_summary, new_reviewed, new_ambiguous, quote_id),
        )

        if target_rfq_id:
            _reconcile_rfq_quote_coverage(cur, target_rfq_id)
        if old_rfq_id and old_rfq_id != target_rfq_id:
            _reconcile_rfq_quote_coverage(cur, old_rfq_id)

        # If this quote is currently accepted, keep linked enquiry prices synced
        if q["status"] == "ACCEPTED":
            cur.execute("SELECT enquiry_id FROM rfqs WHERE id = %s", (target_rfq_id,))
            rfq = cur.fetchone()
            if rfq and rfq["enquiry_id"]:
                _reconcile_enquiry_after_rfq_or_quote_change(cur, rfq["enquiry_id"])

        log_audit(cur, user["email"], "QUOTE_UPDATED", quote_id, f"rfq={target_rfq_id}; price={new_price} {new_currency}; reviewed={new_reviewed}")
        conn.commit()
        return {"status": "updated", "id": quote_id, "rfq_id": target_rfq_id}
    finally:
        conn.close()


@app.delete("/api/quotes/{quote_id}")
def delete_quote(quote_id: str, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        q_row = _assert_record_owner(cur, "supplier_quotes", quote_id, user["email"], "Quote")
        cur.execute("DELETE FROM supplier_quotes WHERE id = %s", (quote_id,))
        if q_row:
            rfq_id = q_row["rfq_id"]
            _reconcile_rfq_quote_coverage(cur, rfq_id)
            if q_row["status"] == "ACCEPTED":
                cur.execute("SELECT enquiry_id FROM rfqs WHERE id = %s", (rfq_id,))
                rfq = cur.fetchone()
                _reconcile_enquiry_after_rfq_or_quote_change(cur, rfq["enquiry_id"] if rfq else None)
        log_audit(cur, user["email"], "QUOTE_DELETED", quote_id)
        conn.commit()
        return {"status": "deleted", "id": quote_id}
    finally:
        conn.close()


@app.post("/api/quotes/accept")
def accept_supplier_quote(req: AcceptQuoteRequest, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        quote = _assert_record_owner(cur, "supplier_quotes", req.quote_id, user["email"], "Quote")
        if not quote.get("rfq_id"):
            raise HTTPException(status_code=400, detail="Assign an RFQ Reference ID via Review before accepting this quote.")

        rfq = _assert_record_owner(cur, "rfqs", quote["rfq_id"], user["email"], "RFQ")
        quote_currency = (quote.get("currency") or "USD").strip().upper()
        enquiry_currency = quote_currency
        if rfq.get("enquiry_id"):
            cur.execute("SELECT currency FROM enquiries WHERE id = %s", (rfq["enquiry_id"],))
            enquiry_row = cur.fetchone()
            if enquiry_row:
                enquiry_currency = (enquiry_row.get("currency") or "USD").strip().upper()
        cost_price = _convert_currency_amount(float(quote.get("quoted_price_mt") or 0.0), quote_currency, enquiry_currency)
        margin = float(req.margin_per_mt or 0.0)
        selling_price = round(cost_price + margin, 4)
        quote_grade = (quote.get("fuel_grade") or (rfq.get("fuel_grade") if rfq else "") or "VLSFO").split(",")[0].strip().upper()

        expected_grades = {g.upper() for g in _split_csv_tokens(rfq.get("fuel_grade") if rfq else "")}
        if rfq and rfq.get("enquiry_id"):
            cur.execute("SELECT fuel_grade, product_lines_json FROM enquiries WHERE id = %s", (rfq["enquiry_id"],))
            enq_row = cur.fetchone()
            if enq_row:
                for g in _split_csv_tokens(enq_row.get("fuel_grade")):
                    expected_grades.add(g.upper())
                if enq_row.get("product_lines_json"):
                    try:
                        for pl in json.loads(enq_row["product_lines_json"]):
                            pg = (pl.get("product") or "").strip().upper()
                            if pg:
                                expected_grades.add(pg)
                    except Exception:
                        pass
        if expected_grades and quote_grade and quote_grade not in expected_grades:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot accept {quote_grade}: this RFQ only requested {', '.join(sorted(expected_grades))}. Reassign or delete this mismatched quote.",
            )

        # Reset previously accepted quotes ONLY for the same (port, fuel_grade) on this enquiry (or this RFQ)
        rfq_port_val = (rfq.get("port") or "").strip() if rfq else ""
        if rfq and rfq.get("enquiry_id"):
            cur.execute(
                """
                UPDATE supplier_quotes sq
                SET status = 'Reply Received'
                FROM rfqs r
                WHERE sq.rfq_id = r.id
                  AND r.enquiry_id = %s
                  AND LOWER(TRIM(COALESCE(r.port, ''))) = LOWER(TRIM(%s))
                  AND sq.status = 'ACCEPTED'
                  AND UPPER(SPLIT_PART(COALESCE(sq.fuel_grade, ''), ',', 1)) = %s
                """,
                (rfq["enquiry_id"], rfq_port_val, quote_grade),
            )
        else:
            cur.execute(
                """
                UPDATE supplier_quotes
                SET status = 'Reply Received'
                WHERE rfq_id = %s
                  AND status = 'ACCEPTED'
                  AND UPPER(SPLIT_PART(COALESCE(fuel_grade, ''), ',', 1)) = %s
                """,
                (quote["rfq_id"], quote_grade),
            )

        cur.execute(
            """
            UPDATE supplier_quotes
            SET status = 'ACCEPTED',
                margin_per_mt = %s,
                selling_price_mt = %s,
                reviewed = TRUE,
                ambiguous_rfq = FALSE
            WHERE id = %s
            """,
            (margin, selling_price, req.quote_id),
        )
        _reconcile_rfq_quote_coverage(cur, quote["rfq_id"])

        if rfq and rfq["enquiry_id"]:
            _reconcile_enquiry_after_rfq_or_quote_change(cur, rfq["enquiry_id"])

        log_audit(cur, user["email"], "QUOTE_ACCEPTED", req.quote_id, f"grade={quote_grade}; cost={cost_price}; selling={selling_price}")
        conn.commit()
        return {
            "status": "accepted",
            "fuel_grade": quote_grade,
            "winning_supplier": quote["supplier_name"],
            "cost_price_mt": cost_price,
            "margin_per_mt": margin,
            "selling_price_mt": selling_price,
            "currency": enquiry_currency,
        }
    finally:
        conn.close()


@app.put("/api/market-prices")
def upsert_market_price(req: MarketPriceUpdate, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        now_iso = now_local_iso()
        port_s = req.port.strip()
        grade_s = req.fuel_grade.strip().upper()
        port_slug = re.sub(r"[^A-Z0-9]", "", port_s.upper())[:6] or "PORT"
        mid = f"MKT-{port_slug}-{grade_s}"
        cur.execute(
            """
            INSERT INTO market_prices (id, port, fuel_grade, market_price_mt, currency, source, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (port, fuel_grade) DO UPDATE SET
                market_price_mt = EXCLUDED.market_price_mt,
                currency = EXCLUDED.currency,
                source = EXCLUDED.source,
                updated_at = EXCLUDED.updated_at
            """,
            (mid, port_s, grade_s, req.market_price_mt, req.currency, req.source or "Manual Market Benchmark", now_iso),
        )
        conn.commit()
        cur.execute("SELECT * FROM market_prices WHERE port = %s AND fuel_grade = %s", (port_s, grade_s))
        return dict(cur.fetchone())
    finally:
        conn.close()


@app.post("/api/market-prices/sync-live")
def sync_live_market_prices(user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        try:
            records, summary_source = _sync_live_market_prices_db(conn)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Could not fetch live market prices: {exc}")
        if not records:
            raise HTTPException(status_code=502, detail="Live market feed returned no price entries.")
        cur = conn.cursor()
        log_audit(cur, user["email"], "MARKET_PRICES_SYNCED", "MARKET", f"count={len(records)}; source={summary_source}")
        conn.commit()
        cur.execute("SELECT * FROM market_prices ORDER BY port ASC, fuel_grade ASC")
        return {
            "status": "synced",
            "updated_count": len(records),
            "source": summary_source,
            "prices": [dict(r) for r in cur.fetchall()],
        }
    finally:
        conn.close()


@app.post("/api/enquiries/{enquiry_id}/send-offer")
def send_offer_to_customer(enquiry_id: str, req: SendOfferRequest, user: dict = Depends(require_auth)):
    customer_email = (req.customer_email or "").strip()
    if not _is_valid_email(customer_email):
        raise HTTPException(status_code=400, detail="Enter a valid customer email address before sending an offer.")

    conn = get_db()
    try:
        cur = conn.cursor()
        enq = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")
        if enq.get("confirmed_at"):
            raise HTTPException(status_code=400, detail="Enquiry is already confirmed.")
        if enq.get("offer_sent_at") and enq.get("status") not in ("Revision Requested", "Revised — Review RFQs"):
            raise HTTPException(status_code=400, detail="Offer already sent to customer")

        cost_price = float(enq["cost_price_mt"] or 0.0)
        margin = float(req.margin_per_mt or 0.0)
        offer_price = float(req.offer_price_mt) if req.offer_price_mt is not None else (cost_price + margin)
        if cost_price > 0 and req.offer_price_mt is not None:
            margin = round(offer_price - cost_price, 4)

        source_msg_id = None
        if enq.get("source_email_id") and "@" in str(enq["source_email_id"]):
            raw_mid = str(enq["source_email_id"]).strip()
            source_msg_id = raw_mid if raw_mid.startswith("<") else f"<{raw_mid}>"
        elif enq.get("contact_email"):
            cur.execute(
                """
                SELECT id FROM emails
                WHERE LOWER(sender_email) = LOWER(%s)
                  AND LOWER(COALESCE(owner_email, '')) = LOWER(%s)
                  AND status NOT IN ('SUPPLIER_QUOTE', 'CUSTOMER_CONFIRMATION')
                ORDER BY received_at DESC LIMIT 1
                """,
                (enq["contact_email"], user["email"]),
            )
            src_row = cur.fetchone()
            if src_row and src_row.get("id") and "@" in str(src_row["id"]):
                raw_mid = str(src_row["id"]).strip()
                source_msg_id = raw_mid if raw_mid.startswith("<") else f"<{raw_mid}>"

        now_iso = now_local_iso()
        offer_id = f"OFF-{int(time.time() * 1000)}"
        offer_msg_id = f"<{offer_id}.{enquiry_id}@maritimedesk.local>"

        mailbox_cfg = get_mailbox_config(cur, user["email"])
        smtp_sent = False
        if mailbox_cfg.get("configured"):
            try:
                sender_addr = mailbox_cfg["mailbox_email"]
                smtp_host = mailbox_cfg.get("smtp_host") or "smtp.gmail.com"
                smtp_port = int(mailbox_cfg.get("smtp_port") or 465)
                msg = MIMEMultipart()
                msg["From"] = sender_addr
                msg["To"] = customer_email
                msg["Subject"] = req.subject
                msg["Message-ID"] = offer_msg_id
                if source_msg_id:
                    msg["In-Reply-To"] = source_msg_id
                    msg["References"] = source_msg_id
                msg.attach(MIMEText(req.body, "plain"))

                if smtp_port == 465:
                    server_cm = smtplib.SMTP_SSL(smtp_host, 465, timeout=15)
                else:
                    server_cm = smtplib.SMTP(smtp_host, smtp_port, timeout=15)
                with server_cm as server:
                    if smtp_port != 465:
                        server.starttls()
                    server.login(sender_addr, mailbox_cfg["mailbox_password"])
                    server.sendmail(sender_addr, [customer_email], msg.as_string())
                smtp_sent = True
            except Exception as exc:
                raise HTTPException(status_code=502, detail=f"SMTP send failed ({sender_addr}): {exc}")

        cur.execute(
            """
            INSERT INTO customer_offers (
                id, enquiry_id, customer_name, customer_email, subject, body,
                cost_price_mt, margin_per_mt, offer_price_mt, currency, validity, terms, smtp_sent, sent_at, smtp_message_id, status, owner_email
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'SENT', %s)
            """,
            (
                offer_id,
                enquiry_id,
                enq["customer_name"],
                customer_email,
                req.subject,
                req.body,
                cost_price,
                margin,
                offer_price,
                enq["currency"] or "USD",
                req.validity or "",
                req.terms or "",
                smtp_sent,
                now_iso,
                offer_msg_id,
                user["email"].strip().lower(),
            ),
        )

        cur.execute(
            """
            UPDATE enquiries
            SET status = 'Offer Sent to Customer',
                selling_price_mt = %s,
                offer_sent_at = %s,
                offer_to_email = %s,
                offer_validity = %s,
                offer_terms = %s
            WHERE id = %s
            """,
            (offer_price, now_iso, customer_email, req.validity or "", req.terms or "", enquiry_id),
        )

        # Keep accepted supplier quote margin/selling prices synced (single or multi-grade manual entry)
        if req.grade_offers:
            for go in req.grade_offers:
                qid = go.get("quote_id")
                if not qid or go.get("offer_price_mt") is None:
                    continue
                cur.execute("SELECT quoted_price_mt, currency FROM supplier_quotes WHERE id = %s", (qid,))
                qrow = cur.fetchone()
                if qrow:
                    g_offer = float(go["offer_price_mt"])
                    g_cost = _convert_currency_amount(
                        float(qrow["quoted_price_mt"] or 0.0),
                        qrow.get("currency") or "USD",
                        enq.get("currency") or "USD",
                    )
                    g_margin = round(g_offer - g_cost, 4)
                    cur.execute(
                        "UPDATE supplier_quotes SET margin_per_mt = %s, selling_price_mt = %s WHERE id = %s",
                        (g_margin, g_offer, qid),
                    )
        else:
            cur.execute(
                """
                SELECT sq.id
                FROM supplier_quotes sq
                JOIN rfqs r ON r.id = sq.rfq_id
                WHERE r.enquiry_id = %s AND sq.status = 'ACCEPTED'
                """,
                (enquiry_id,),
            )
            accepted_ids = [r["id"] for r in cur.fetchall()]
            if len(accepted_ids) == 1:
                cur.execute(
                    """
                    UPDATE supplier_quotes
                    SET margin_per_mt = %s,
                        selling_price_mt = %s
                    WHERE id = %s
                    """,
                    (margin, offer_price, accepted_ids[0]),
                )

        log_audit(cur, user["email"], "OFFER_SENT", enquiry_id, f"to={customer_email}; price={offer_price}")
        conn.commit()
        return {
            "status": "offer_sent",
            "offer_id": offer_id,
            "smtp_sent": smtp_sent,
            "customer_email": customer_email,
            "cost_price_mt": cost_price,
            "margin_per_mt": margin,
            "offer_price_mt": offer_price,
            "sent_at": now_iso,
        }
    finally:
        conn.close()


class SupplierConfirmDraft(BaseModel):
    supplier_email: str
    subject: str
    body: str


class ConfirmSuppliersRequest(BaseModel):
    items: Optional[List[SupplierConfirmDraft]] = None


@app.post("/api/enquiries/{enquiry_id}/confirm-suppliers")
def confirm_winning_suppliers(enquiry_id: str, req: ConfirmSuppliersRequest, user: dict = Depends(require_auth)):
    conn = get_db()
    try:
        cur = conn.cursor()
        enq = _assert_record_owner(cur, "enquiries", enquiry_id, user["email"], "Enquiry")

        cur.execute("SELECT id FROM supplier_confirmations WHERE enquiry_id = %s LIMIT 1", (enquiry_id,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="Supplier confirmation already sent for this enquiry")

        cur.execute(
            """
            SELECT sq.*, r.vessel_name AS rfq_vessel, r.port AS rfq_port
            FROM supplier_quotes sq
            JOIN rfqs r ON r.id = sq.rfq_id
            WHERE r.enquiry_id = %s AND sq.status = 'ACCEPTED'
              AND LOWER(COALESCE(r.owner_email, '')) = LOWER(%s)
            ORDER BY sq.received_at ASC
            """,
            (enquiry_id, user["email"]),
        )
        accepted_rows = [dict(r) for r in cur.fetchall()]
        if not accepted_rows:
            raise HTTPException(status_code=400, detail="Accept at least one winning supplier quote first")

        # Group awarded grades by supplier email: 1 supplier -> 1 email; different suppliers -> separate emails
        grouped = {}
        for row in accepted_rows:
            em_l = (row.get("supplier_email") or "").strip().lower()
            if not em_l:
                continue
            if em_l not in grouped:
                grouped[em_l] = {
                    "supplier_name": row.get("supplier_name") or em_l,
                    "supplier_email": (row.get("supplier_email") or "").strip(),
                    "rfq_id": row.get("rfq_id") or "",
                    "quotes": [],
                }
            grouped[em_l]["quotes"].append(row)

        if not grouped:
            raise HTTPException(status_code=400, detail="No valid supplier email addresses found on accepted quotes")

        override_map = {
            (it.supplier_email or "").strip().lower(): it
            for it in (req.items or [])
            if (it.supplier_email or "").strip()
        }

        mailbox_cfg = get_mailbox_config(cur, user["email"])
        now_iso = now_local_iso()
        sent_records = []
        any_smtp_sent = False

        for idx, (em_l, grp) in enumerate(grouped.items()):
            sup_email = grp["supplier_email"]
            sup_name = grp["supplier_name"]
            rfq_id = grp["rfq_id"]
            grade_names = []
            grade_lines = []
            port_names = []
            for q in grp["quotes"]:
                g = (q.get("fuel_grade") or "VLSFO").split(",")[0].strip().upper()
                q_port = (q.get("rfq_port") or enq.get("port") or "").strip()
                if g not in grade_names:
                    grade_names.append(g)
                if q_port and q_port not in port_names:
                    port_names.append(q_port)
                q_qty = q.get("offered_qty_mt") or enq.get("min_qty") or ""
                qty_label = f"{q_qty} {enq.get('uom') or 'MT'}" if q_qty else f"{enq.get('uom') or 'MT'}"
                port_prefix = f"[{q_port}] " if len(_split_csv_tokens(enq.get("port"))) > 1 and q_port else ""
                grade_lines.append(
                    f"  • {port_prefix}{g} ({qty_label}): {q.get('currency') or 'USD'} {float(q.get('quoted_price_mt') or 0):.2f} / {enq.get('uom') or 'MT'}"
                )

            ports_header = ", ".join(port_names) if port_names else (enq.get("port") or "")
            ov = override_map.get(em_l)
            subj = (ov.subject if ov and ov.subject.strip() else "") or (
                f"Re: RFQ [{rfq_id}] - Order Confirmation ({', '.join(grade_names)}) - {enq.get('vessel_name') or 'TBN'} ({ports_header})"
            )
            imo_str = f" (IMO: {enq['imo']})" if enq.get("imo") else ""
            body = (ov.body if ov and ov.body.strip() else "") or "\n".join(
                [
                    f"Dear {sup_name},",
                    "",
                    f"Please treat this email as our firm order confirmation referencing {rfq_id} ({enquiry_id}):",
                    f"- Vessel: {enq.get('vessel_name') or 'TBN'}{imo_str}",
                    f"- Port: {ports_header}",
                    f"- Awarded Grade(s) & Agreed Cost ({len(grade_lines)}):",
                    *grade_lines,
                    f"- Validity / Terms: {grp['quotes'][0].get('validity') or 'As quoted'} | {grp['quotes'][0].get('terms') or 'As quoted'}",
                    "",
                    "Kindly acknowledge receipt and proceed with bunker delivery stem arrangements.",
                    "",
                    "Best regards,",
                    f"Maritime Desk Trading Team ({user['email']})",
                ]
            )

            # Look up original RFQ / supplier reply Message-ID to thread cleanly
            thread_ids = []
            if rfq_id:
                cur.execute(
                    "SELECT smtp_message_id FROM rfq_suppliers WHERE rfq_id = %s AND LOWER(supplier_email) = LOWER(%s) LIMIT 1",
                    (rfq_id, sup_email),
                )
                rs_row = cur.fetchone()
                if rs_row and rs_row.get("smtp_message_id"):
                    thread_ids.append(rs_row["smtp_message_id"])
            cur.execute(
                """
                SELECT id FROM emails
                WHERE status = 'SUPPLIER_QUOTE' AND LOWER(sender_email) = LOWER(%s) AND id LIKE '<%%>'
                ORDER BY received_at DESC LIMIT 1
                """,
                (sup_email,),
            )
            rep_row = cur.fetchone()
            if rep_row and rep_row.get("id"):
                thread_ids.append(rep_row["id"])

            conf_id = f"SC-{int(time.time() * 1000)}-{idx + 1}"
            conf_msg_id = f"<{conf_id}.{enquiry_id}@maritimedesk.local>"
            smtp_sent = False
            if mailbox_cfg.get("configured"):
                try:
                    sender_addr = mailbox_cfg["mailbox_email"]
                    smtp_host = mailbox_cfg.get("smtp_host") or "smtp.gmail.com"
                    smtp_port = int(mailbox_cfg.get("smtp_port") or 465)
                    msg = MIMEMultipart()
                    msg["From"] = sender_addr
                    msg["To"] = sup_email
                    msg["Subject"] = subj
                    msg["Message-ID"] = conf_msg_id
                    if thread_ids:
                        msg["In-Reply-To"] = thread_ids[-1]
                        msg["References"] = " ".join(thread_ids)
                    msg.attach(MIMEText(body, "plain"))
                    if smtp_port == 465:
                        server_cm = smtplib.SMTP_SSL(smtp_host, 465, timeout=15)
                    else:
                        server_cm = smtplib.SMTP(smtp_host, smtp_port, timeout=15)
                    with server_cm as server:
                        if smtp_port != 465:
                            server.starttls()
                        server.login(sender_addr, mailbox_cfg["mailbox_password"])
                        server.sendmail(sender_addr, [sup_email], msg.as_string())
                    smtp_sent = True
                    any_smtp_sent = True
                except Exception as exc:
                    raise HTTPException(status_code=502, detail=f"SMTP send failed for {sup_email}: {exc}")

            cur.execute(
                """
                INSERT INTO supplier_confirmations (
                    id, enquiry_id, rfq_id, supplier_name, supplier_email,
                    fuel_grades, subject, body, smtp_sent, smtp_message_id, sent_at, owner_email
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    conf_id,
                    enquiry_id,
                    rfq_id,
                    sup_name,
                    sup_email,
                    ", ".join(grade_names),
                    subj,
                    body,
                    smtp_sent,
                    conf_msg_id,
                    now_iso,
                    user["email"].strip().lower(),
                ),
            )
            sent_records.append({
                "id": conf_id,
                "supplier_name": sup_name,
                "supplier_email": sup_email,
                "fuel_grades": ", ".join(grade_names),
                "smtp_sent": smtp_sent,
            })

        log_audit(
            cur,
            user["email"],
            "SUPPLIER_CONFIRMATION_SENT",
            enquiry_id,
            f"emails={len(sent_records)}; recipients={','.join(r['supplier_email'] for r in sent_records)}",
        )
        conn.commit()
        return {
            "status": "sent",
            "emails_sent": len(sent_records),
            "smtp_sent": any_smtp_sent,
            "recipients": sent_records,
        }
    finally:
        conn.close()


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("APP_PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
