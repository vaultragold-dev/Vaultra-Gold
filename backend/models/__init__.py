"""SQLAlchemy ORM models for Vaultra DigiGold multi-tenant platform."""
import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    Column, String, Float, Integer, Boolean, DateTime, Text, ForeignKey, JSON, Enum as SAEnum, Index
)
from sqlalchemy.orm import relationship
from database import Base


def utcnow():
    return datetime.now(timezone.utc)


def gen_uuid():
    return str(uuid.uuid4())


# ─── Jeweller (Tenant) ───────────────────────────────────────────────────────
class Jeweller(Base):
    __tablename__ = "jewellers"

    id = Column(String, primary_key=True, default=gen_uuid)
    business_name = Column(String(200), nullable=False)
    owner_name = Column(String(200), nullable=False)
    phone = Column(String(15), unique=True, nullable=False)
    email = Column(String(200), unique=True, nullable=False)
    password_hash = Column(String(200), nullable=False)
    pan = Column(String(10), default="")
    aadhaar = Column(String(12), default="")
    address = Column(Text, default="")
    city = Column(String(100), default="")
    state = Column(String(100), default="")
    pincode = Column(String(6), default="")
    logo_url = Column(String(500), default="")
    primary_color = Column(String(7), default="#D4AF37")
    secondary_color = Column(String(7), default="#1A1A2E")
    accent_color = Column(String(7), default="")
    background_color = Column(String(7), default="")
    text_color = Column(String(7), default="")
    app_font = Column(String(60), default="")  # App Studio font style key (white_label.FONT_PAIRS)
    font_scale = Column(Float, default=1.0)  # App Studio text size multiplier (0.85 - 1.25)
    button_color = Column(String(7), default="")  # velvet themes: own button / accent colour ("" = champagne gold)
    store_lat = Column(Float, nullable=True)
    store_lng = Column(Float, nullable=True)
    store_hours = Column(String(120), default="")
    domain = Column(String(200), default="")
    admin_domain = Column(String(200), default="")
    gold_buy_markup_pct = Column(Float, default=0.0)
    gold_sell_discount_pct = Column(Float, default=3.0)
    silver_buy_markup_pct = Column(Float, default=0.0)
    silver_sell_discount_pct = Column(Float, default=3.0)
    gold_commission_per_g = Column(Float, default=0.0)
    silver_commission_per_g = Column(Float, default=0.0)
    gold22_commission_per_g = Column(Float, default=0.0)
    gold18_commission_per_g = Column(Float, default=0.0)
    # White-label app (App Studio)
    app_name = Column(String(60), default="")
    bundle_id = Column(String(120), default="")
    theme_preset = Column(String(40), default="")
    splash_url = Column(String(500), default="")
    app_status = Column(String(30), default="details_pending")
    app_version = Column(String(20), default="1.0.0")
    store_short = Column(String(80), default="")
    store_long = Column(Text, default="")
    store_keywords = Column(String(100), default="")
    support_email = Column(String(200), default="")
    store_creds_key = Column(String(40), default="")  # suffix of the GitHub secrets holding THIS jeweller's Play/App Store credentials
    app_build_number = Column(Integer, default=0)  # monotonic Android versionCode / iOS buildNumber, +1 per cloud build
    min_redemption_grams = Column(Float, default=1.0)
    status = Column(String(20), default="active")  # active, suspended, pending
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    customers = relationship("Customer", back_populates="jeweller")
    products = relationship("Product", back_populates="jeweller")
    transactions = relationship("Transaction", back_populates="jeweller")


# ─── Customer ────────────────────────────────────────────────────────────────
class Customer(Base):
    __tablename__ = "customers"

    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    phone = Column(String(15), nullable=False)
    first_name = Column(String(100), default="")
    last_name = Column(String(100), default="")
    email = Column(String(200), default="")
    dob = Column(String(20), default="")
    gender = Column(String(10), default="")
    wallet_id = Column(String(20), unique=True, nullable=False)  # Display ID for shop redemption
    gold_grams = Column(Float, default=0.0)
    silver_grams = Column(Float, default=0.0)
    invested = Column(Float, default=0.0)
    wallet_balance = Column(Float, default=0.0)
    referral_code = Column(String(10), unique=True, nullable=False)
    referral_balance = Column(Float, default=0.0)
    referred_by = Column(String, ForeignKey("customers.id"), nullable=True)
    kyc_status = Column(String(20), default="not_submitted")  # not_submitted, pending, approved, rejected
    kyc_data = Column(JSON, default=dict)
    mpin_reset_at = Column(DateTime(timezone=True), nullable=True)  # shop/master asked the customer to set a new MPIN
    # MPIN kept on the server (bcrypt of a keyed digest, never the digits): the same MPIN works after a new login or
    # on a new phone, and the server can check it before a redemption.
    mpin_hash = Column(String(100), nullable=True)
    mpin_set_at = Column(DateTime(timezone=True), nullable=True)
    mpin_fails = Column(Integer, default=0)  # wrong tries since the last correct one
    mpin_locked_until = Column(DateTime(timezone=True), nullable=True)
    redeem_hold_until = Column(DateTime(timezone=True), nullable=True)  # no redemption until then (MPIN was replaced using OTP)
    # My Profile: photo, address, PAN, bank details (photo_url, address, city, state, pincode, country, pan_number,
    # pan_card_id, bank_name, bank_branch, bank_account, bank_ifsc, cheque_id). Document ids point to private uploads.
    profile = Column(JSON, default=dict)
    status = Column(String(20), default="active")
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    jeweller = relationship("Jeweller", back_populates="customers")
    transactions = relationship("Transaction", back_populates="customer")
    sips = relationship("SIP", back_populates="customer")
    alerts = relationship("Alert", back_populates="customer")
    goals = relationship("Goal", back_populates="customer")
    notifications = relationship("Notification", back_populates="customer")

    __table_args__ = (
        Index("ix_customer_jeweller_phone", "jeweller_id", "phone", unique=True),
    )


# ─── OTP Challenge ───────────────────────────────────────────────────────────
class OtpChallenge(Base):
    __tablename__ = "otp_challenges"

    id = Column(String, primary_key=True, default=gen_uuid)
    phone = Column(String(15), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    digest = Column(String(100), nullable=False)
    attempts = Column(Integer, default=0)
    used = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    expires_at = Column(DateTime(timezone=True), nullable=False)


# ─── Transaction ─────────────────────────────────────────────────────────────
class Transaction(Base):
    __tablename__ = "transactions"

    id = Column(String, primary_key=True, default=gen_uuid)
    invoice_no = Column(String(20), nullable=False)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    type = Column(String(30), nullable=False)  # buy, sell, sip, gift_sent, gift_received, redemption, reversal, buy_silver
    metal = Column(String(10), default="gold")
    grams = Column(Float, default=0.0)
    rate = Column(Float, default=0.0)
    amount = Column(Float, default=0.0)
    gst = Column(Float, default=0.0)
    total = Column(Float, default=0.0)
    method = Column(String(30), default="upi")
    status = Column(String(20), default="completed")  # completed, processing, failed, reversed
    note = Column(Text, default="")
    extra = Column(JSON, default=dict)
    pool_contribution = Column(Boolean, default=False)  # Whether this contributed to pool
    created_at = Column(DateTime(timezone=True), default=utcnow)

    customer = relationship("Customer", back_populates="transactions")
    jeweller = relationship("Jeweller", back_populates="transactions")

    __table_args__ = (
        Index("ix_txn_customer_date", "customer_id", "created_at"),
        Index("ix_txn_jeweller_date", "jeweller_id", "created_at"),
    )


# ─── Order (for payment flow) ───────────────────────────────────────────────
class Order(Base):
    __tablename__ = "orders"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    metal = Column(String(10), default="gold")
    grams = Column(Float, default=0.0)
    rate = Column(Float, default=0.0)
    amount = Column(Float, default=0.0)
    gst = Column(Float, default=0.0)
    total = Column(Float, default=0.0)
    status = Column(String(20), default="created")  # created, paid, failed
    provider = Column(String(20), default="mock")
    payment_id = Column(String(100), default="")
    method = Column(String(30), default="")
    paid_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Pool Accumulator ────────────────────────────────────────────────────────
class PoolAccumulator(Base):
    __tablename__ = "pool_accumulator"

    id = Column(String, primary_key=True, default=gen_uuid)
    total_grams = Column(Float, default=0.0)
    threshold_grams = Column(Float, default=10.0)
    status = Column(String(20), default="accumulating")  # accumulating, triggered, procured
    triggered_at = Column(DateTime(timezone=True), nullable=True)
    procured_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class PoolContribution(Base):
    __tablename__ = "pool_contributions"

    id = Column(String, primary_key=True, default=gen_uuid)
    pool_id = Column(String, ForeignKey("pool_accumulator.id"), nullable=False)
    transaction_id = Column(String, ForeignKey("transactions.id"), nullable=False)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    grams = Column(Float, default=0.0)
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Bifurcation Invoice ────────────────────────────────────────────────────
class BifurcationInvoice(Base):
    __tablename__ = "bifurcation_invoices"

    id = Column(String, primary_key=True, default=gen_uuid)
    pool_id = Column(String, ForeignKey("pool_accumulator.id"), nullable=False)
    total_grams = Column(Float, default=0.0)
    details = Column(JSON, default=list)  # [{jeweller_id, jeweller_name, customer_id, customer_name, grams}]
    status = Column(String(20), default="generated")
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Product (Jewellery Catalog) ─────────────────────────────────────────────
class Product(Base):
    __tablename__ = "products"

    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    name = Column(String(200), nullable=False)
    category = Column(String(50), default="")
    grams = Column(Float, default=0.0)
    making_charges = Column(Float, default=0.0)
    making_pct = Column(Float, default=12.0)
    purity = Column(String(5), default="22K")  # 24K / 22K / 18K — priced from live 24K by purity
    image_url = Column(String(500), default="")
    images = Column(JSON, default=list)  # up to 5 photo URLs (first one = image_url)
    tag = Column(String(50), default="")
    description = Column(Text, default="")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    jeweller = relationship("Jeweller", back_populates="products")


# ─── Gold Schemes (shop's own monthly instalment plans, e.g. "pay 11, get benefit") ───
class GoldScheme(Base):
    __tablename__ = "gold_schemes"

    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False, index=True)
    name = Column(String(120), nullable=False)
    tagline = Column(String(160), default="")
    banner_url = Column(String(500), default="")
    min_installment = Column(Float, default=1000.0)
    installment_step = Column(Float, default=500.0)     # instalment must be a multiple of this
    months = Column(Integer, default=11)                 # number of monthly instalments (tenure)
    benefit_pct = Column(Float, default=100.0)           # special benefit = % of ONE instalment, paid at maturity
    redeem_days = Column(Integer, default=30)            # buy jewellery within N days after the last instalment
    benefits = Column(JSON, default=list)                # ["...", "..."]
    steps = Column(JSON, default=list)                   # how it works
    terms = Column(JSON, default=list)                   # terms & conditions, point-wise
    is_active = Column(Boolean, default=True)
    archived = Column(Boolean, default=False)  # deleted by the shop while it still had past members (records are kept)
    sort = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class SchemeEnrollment(Base):
    __tablename__ = "scheme_enrollments"

    id = Column(String, primary_key=True, default=gen_uuid)
    scheme_id = Column(String, ForeignKey("gold_schemes.id"), nullable=False, index=True)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False, index=True)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False, index=True)
    account_no = Column(String(30), default="")
    installment = Column(Float, nullable=False)
    months = Column(Integer, nullable=False)
    benefit_pct = Column(Float, default=0.0)
    paid_count = Column(Integer, default=0)
    paid_total = Column(Float, default=0.0)
    status = Column(String(20), default="active")  # active | matured | redeemed | cancelled
    snapshot = Column(JSON, default=dict)          # scheme name/banner/terms at the time of joining
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class SchemePayment(Base):
    __tablename__ = "scheme_payments"

    id = Column(String, primary_key=True, default=gen_uuid)
    enrollment_id = Column(String, ForeignKey("scheme_enrollments.id"), nullable=False, index=True)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False, index=True)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    installment_no = Column(Integer, default=1)
    amount = Column(Float, nullable=False)
    status = Column(String(20), default="created")  # created | paid | failed
    method = Column(String(30), default="")           # razorpay | cash | upi_in_store | mock
    reference = Column(String(120), default="")
    note = Column(String(200), default="")
    paid_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Redemption / Pickup ─────────────────────────────────────────────────────
class Pickup(Base):
    __tablename__ = "pickups"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    transaction_id = Column(String, ForeignKey("transactions.id"), nullable=True)  # null while a redeem request awaits the store
    item = Column(String(200), nullable=False)
    grams = Column(Float, default=0.0)
    making_charges = Column(Float, default=0.0)
    otp = Column(String(6), nullable=False)
    attempts = Column(Integer, default=0)
    locked = Column(Boolean, default=False)
    status = Column(String(20), default="pending")  # pending, collected, cancelled
    collected_at = Column(DateTime(timezone=True), nullable=True)
    collected_by = Column(String(100), default="")
    created_at = Column(DateTime(timezone=True), default=utcnow)


class RedeemPass(Base):
    """A customer's one-time permission to collect metal at the store. Created in the app after the MPIN is checked;
    nothing leaves the vault until the store confirms the pass with the code the customer shows at the counter."""
    __tablename__ = "redeem_passes"

    id = Column(String, primary_key=True, default=gen_uuid)
    ref = Column(String(16), nullable=False, index=True)  # shown to both sides, e.g. RP-7K2M9Q (not a secret)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False, index=True)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False, index=True)
    kind = Column(String(10), default="grams")  # grams | coin | product
    metal = Column(String(10), default="gold")
    grams = Column(Float, default=0.0)  # fine metal that leaves the vault
    item = Column(String(200), default="")
    product_id = Column(String, nullable=True)
    making_charges = Column(Float, default=0.0)
    code_hash = Column(String(64), default="", index=True)  # sha256 of the code in the QR; the code itself is never stored
    code_expires_at = Column(DateTime(timezone=True), nullable=True)
    attempts = Column(Integer, default=0)  # wrong codes tried against this pass
    status = Column(String(12), default="active", index=True)  # active | used | cancelled | expired
    expires_at = Column(DateTime(timezone=True), nullable=False)
    transaction_id = Column(String, ForeignKey("transactions.id"), nullable=True)
    used_at = Column(DateTime(timezone=True), nullable=True)
    used_by = Column(String(100), default="")
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── SIP ─────────────────────────────────────────────────────────────────────
class SIP(Base):
    __tablename__ = "sips"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    amount = Column(Float, default=0.0)
    frequency = Column(String(10), default="monthly")  # daily, weekly, monthly
    metal = Column(String(10), default="gold")
    status = Column(String(20), default="active")  # active, paused, cancelled
    installments = Column(Integer, default=0)
    grams_accumulated = Column(Float, default=0.0)
    debit_day = Column(Integer, nullable=True)  # the date the customer chose: 1-25 (monthly) or 0-6 from Monday (weekly)
    next_run = Column(DateTime(timezone=True), nullable=True)
    mandate_ref = Column(String(40), default="")  # UPI AutoPay mandate (demo)
    last_status = Column(String(20), default="")  # debited, waiting, failed
    last_error = Column(Text, default="")
    last_run = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    customer = relationship("Customer", back_populates="sips")


# ─── Price Alert ─────────────────────────────────────────────────────────────
class Alert(Base):
    __tablename__ = "alerts"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    target = Column(Float, default=0.0)
    metal = Column(String(10), default="gold")
    alert_type = Column(String(10), default="alert")  # alert, book
    buy_amount = Column(Float, default=0.0)  # for book alert
    status = Column(String(20), default="active")  # active, triggered, deleted
    triggered_at = Column(DateTime(timezone=True), nullable=True)
    triggered_price = Column(Float, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    customer = relationship("Customer", back_populates="alerts")


# ─── Gold Goal ───────────────────────────────────────────────────────────────
class Goal(Base):
    __tablename__ = "goals"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    name = Column(String(100), nullable=False)
    occasion = Column(String(50), default="custom")
    metal = Column(String(10), default="gold")
    target_grams = Column(Float, default=0.0)
    months = Column(Integer, default=12)
    deadline = Column(DateTime(timezone=True), nullable=True)
    start_grams = Column(Float, default=0.0)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    customer = relationship("Customer", back_populates="goals")


# ─── Gift ────────────────────────────────────────────────────────────────────
class Gift(Base):
    __tablename__ = "gifts"

    id = Column(String, primary_key=True, default=gen_uuid)
    sender_id = Column(String, ForeignKey("customers.id"), nullable=False)
    recipient_id = Column(String, ForeignKey("customers.id"), nullable=False)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    grams = Column(Float, default=0.0)
    rate = Column(Float, default=0.0)
    amount = Column(Float, default=0.0)
    theme = Column(String(30), default="diwali")
    message = Column(Text, default="")
    seen = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Notification ────────────────────────────────────────────────────────────
class Notification(Base):
    __tablename__ = "notifications"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    title = Column(String(200), nullable=False)
    message = Column(Text, default="")
    type = Column(String(30), default="general")
    read = Column(Boolean, default=False)
    pushed_at = Column(DateTime(timezone=True), nullable=True)  # when the push worker picked it up (null = not yet)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    customer = relationship("Customer", back_populates="notifications")


# ─── Wallet Transaction ──────────────────────────────────────────────────────
class WalletTransaction(Base):
    __tablename__ = "wallet_transactions"

    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False)
    type = Column(String(20), nullable=False)  # deposit, withdraw, referral, gift
    amount = Column(Float, default=0.0)
    description = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Quote (Price Lock) ──────────────────────────────────────────────────────
class Quote(Base):
    __tablename__ = "quotes"

    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    metal = Column(String(10), default="gold")
    buy = Column(Float, default=0.0)
    sell = Column(Float, default=0.0)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)


# ─── Master Admin ────────────────────────────────────────────────────────────
class MasterAdmin(Base):
    __tablename__ = "master_admins"

    id = Column(String, primary_key=True, default=gen_uuid)
    username = Column(String(100), unique=True, nullable=False)
    password_hash = Column(String(200), nullable=False)
    name = Column(String(200), default="")
    # "owner" = everything; "no_customers" = same console with customer details hidden (enforced in server.py)
    role = Column(String(20), default="owner")
    created_at = Column(DateTime(timezone=True), default=utcnow)


class Banner(Base):
    __tablename__ = "banners"
    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=True, index=True)  # null = platform-wide
    title = Column(String(120), default="")
    subtitle = Column(String(200), default="")
    eyebrow = Column(String(60), default="")
    image_url = Column(Text, default="")
    link = Column(String(60), default="")
    sort = Column(Integer, default=0)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class Faq(Base):
    __tablename__ = "faqs"
    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=True, index=True)
    question = Column(Text, nullable=False)
    answer = Column(Text, nullable=False)
    sort = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class Upload(Base):
    __tablename__ = "uploads"
    id = Column(String, primary_key=True, default=gen_uuid)
    owner = Column(String(80), default="")
    path = Column(Text, nullable=False)
    content_type = Column(String(80), default="image/jpeg")
    size = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(String, primary_key=True, default=gen_uuid)
    actor_type = Column(String(20), default="")
    actor_id = Column(String, default="")
    actor_name = Column(String(200), default="")
    jeweller_id = Column(String, nullable=True, index=True)
    action = Column(String(80), default="")
    target = Column(String(200), default="")
    detail = Column(JSON, default=dict)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class Mt5Booking(Base):
    """BUY orders placed on the MT5 account to cover metal customers bought in the app."""
    __tablename__ = "mt5_bookings"
    id = Column(String, primary_key=True, default=gen_uuid)
    metal = Column(String(10), default="gold")
    symbol = Column(String(40), default="")
    volume = Column(Float, default=0.0)
    grams = Column(Float, default=0.0)
    status = Column(String(20), default="booked")  # booked, failed
    ticket = Column(String(40), default="")
    price = Column(Float, default=0.0)
    error = Column(Text, default="")
    trigger = Column(String(20), default="auto")  # auto, retry
    created_at = Column(DateTime(timezone=True), default=utcnow)


class ShopPayment(Base):
    """Money a shop has paid to the platform (Master) against its metal + GST dues."""
    __tablename__ = "shop_payments"
    id = Column(String, primary_key=True, default=gen_uuid)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False)
    amount = Column(Float, default=0.0)
    paid_on = Column(String(20), default="")
    reference = Column(String(120), default="")
    note = Column(Text, default="")
    created_by = Column(String(120), default="")
    created_at = Column(DateTime(timezone=True), default=utcnow)


class PushDevice(Base):
    """A phone that allowed notifications. The token is issued by the shop's own Firebase project."""
    __tablename__ = "push_devices"
    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, nullable=False, index=True)
    jeweller_id = Column(String, nullable=False, index=True)
    token = Column(String(400), nullable=False, unique=True)
    platform = Column(String(10), default="android")
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow)


class Announcement(Base):
    """A message sent from a panel: to customers' in-app inbox (audience=customers) or to shop panels (audience=shops)."""
    __tablename__ = "announcements"
    id = Column(String, primary_key=True, default=gen_uuid)
    audience = Column(String(12), nullable=False)  # customers | shops
    sender = Column(String(10), nullable=False)  # master | shop
    sender_name = Column(String(200), default="")
    jeweller_id = Column(String, nullable=True, index=True)  # the sending shop, or the one shop a master message is for (null = all shops)
    customer_id = Column(String, nullable=True)  # set when a shop wrote to one customer
    target_name = Column(String(200), default="")
    title = Column(String(200), nullable=False)
    message = Column(Text, default="")
    recipients = Column(Integer, default=0)
    read_by = Column(JSON, default=dict)  # shop updates: {jeweller_id: time it was marked read}
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class KycCheck(Base):
    """One automated KYC verification (Cashfree PAN / DigiLocker / Reverse Penny Drop) — also the billing ledger."""
    __tablename__ = "kyc_checks"
    id = Column(String, primary_key=True, default=gen_uuid)
    customer_id = Column(String, ForeignKey("customers.id"), nullable=False, index=True)
    jeweller_id = Column(String, ForeignKey("jewellers.id"), nullable=False, index=True)
    kind = Column(String(20), nullable=False)  # pan, digilocker, bank
    provider = Column(String(20), default="cashfree")
    mode = Column(String(12), default="sandbox")  # sandbox | production
    ref = Column(String(120), default="", index=True)  # provider request id
    status = Column(String(20), default="created")  # created, success, failed, expired
    result = Column(JSON, default=dict)  # masked, non-sensitive summary only
    return_url = Column(String(500), default="")
    charge = Column(Float, default=0.0)  # ₹ the shop is billed for this check (set when it succeeds in production)
    cost = Column(Float, default=0.0)    # ₹ the KYC provider charges the platform for it (Master's own figure)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow)
