ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS cloudinary_public_id VARCHAR(512);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(100),
  ADD COLUMN IF NOT EXISTS wompi_transaction_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS payment_preference_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS payment_order_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS payment_transaction_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS payment_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_receipt_url TEXT,
  ADD COLUMN IF NOT EXISTS payment_receipt_public_id VARCHAR(512);

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_payment_reference
  ON orders (payment_reference)
  WHERE payment_reference IS NOT NULL;
