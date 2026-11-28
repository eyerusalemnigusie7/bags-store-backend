export function getJwtSecret() {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET is missing or too short. Set a private random value of at least 32 characters in backend/.env.')
  }
  return secret
}

function getPositiveNumber(name, fallback) {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number.`)
  return value
}

export function getShippingSettings() {
  return {
    freeThreshold: getPositiveNumber('FREE_SHIPPING_THRESHOLD', 150),
    fee: getPositiveNumber('SHIPPING_FEE', 12),
  }
}

export function getLowStockThreshold() {
  const threshold = getPositiveNumber('LOW_STOCK_THRESHOLD', 5)
  if (!Number.isInteger(threshold) || threshold > 100000) {
    throw new Error('LOW_STOCK_THRESHOLD must be a whole number between 0 and 100000.')
  }
  return threshold
}
