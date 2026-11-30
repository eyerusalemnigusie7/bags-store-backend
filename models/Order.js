import mongoose from 'mongoose'

const orderLineSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  name: { type: String, required: true, trim: true },
  image: { type: String, required: true },
  price: { type: Number, required: true, min: 0 },
  quantity: { type: Number, required: true, min: 1, max: 99 },
}, { _id: false })

const orderSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  idempotencyKey: { type: String, required: true, immutable: true, select: false },
  requestFingerprint: { type: String, required: true, immutable: true, select: false },
  customerDetails: {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, required: true, trim: true, maxlength: 30 },
  },
  products: { type: [orderLineSchema], required: true, validate: lines => lines.length > 0 },
  shippingAddress: {
    address: { type: String, required: true, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 100 },
  },
  subtotal: { type: Number, required: true, min: 0 },
  shipping: { type: Number, required: true, min: 0 },
  total: { type: Number, required: true, min: 0 },
  currency: { type: String, enum: ['ETB'], default: 'ETB', required: true },
  deliveryDate: { type: Date },
  archivedAt: { type: Date, select: false },
  archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', select: false },
  paymentOption: {
    type: String,
    enum: ['full_payment', 'half_advance_on_delivery'],
    default: 'full_payment',
  },
  advanceAmount: { type: Number, min: 0 },
  balanceDue: { type: Number, min: 0 },
  paymentStatus: { type: String, enum: ['pending', 'partially_paid', 'paid', 'failed', 'cancelled', 'refunded'], default: 'pending' },
  orderStatus: { type: String, enum: ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'delivery_refused', 'cancelled'], default: 'pending' },
  manualPayment: {
    method: { type: String, enum: ['bank_transfer', 'mobile_money'] },
    reference: { type: String, trim: true, maxlength: 120 },
    amountSubmitted: { type: Number, min: 0 },
    amountReceived: { type: Number, min: 0 },
    screenshotPath: { type: String, trim: true, maxlength: 500, select: false },
    screenshotMimeType: { type: String, trim: true, maxlength: 100, select: false },
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  deliveryPayment: {
    amount: { type: Number, min: 0 },
    collectedAt: { type: Date },
    collectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  deliveryRefusal: {
    recordedAt: { type: Date },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  refundRequired: { type: Boolean, default: false },
  emailNotification: {
    status: { type: String, enum: ['not_required', 'pending', 'sent', 'failed'], default: 'not_required' },
    sentAt: { type: Date },
    lastDeliveryDate: { type: Date },
    attempts: { type: Number, default: 0, min: 0 },
    lastError: { type: String, trim: true, maxlength: 500, select: false },
  },
}, { timestamps: { createdAt: true, updatedAt: true }, versionKey: false })

orderSchema.index(
  { idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
    name: 'unique_order_idempotency_key',
  },
)

export default mongoose.model('Order', orderSchema)
