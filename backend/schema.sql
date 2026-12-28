CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  telegram_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  amount_rub INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  h1_client_name TEXT,
  h1_uuid TEXT,
  subscription_url TEXT,
  expires_at INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(customer_id) REFERENCES customers(id)
);

CREATE TABLE IF NOT EXISTS payment_events (
  provider_event_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

-- DimasVPN bot provisioning. These are also created lazily by the Worker.
CREATE TABLE IF NOT EXISTS vpn_subscriptions (
  telegram_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL UNIQUE,
  client_uuid TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  subscription_url TEXT,
  status TEXT NOT NULL DEFAULT 'provisioning',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bot_payment_events (
  event_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  amount_rub INTEGER NOT NULL,
  target_expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  result_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
