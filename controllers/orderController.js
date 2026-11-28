import { createHash } from 'node:crypto'
import path from 'node:path'
import mongoose from 'mongoose'
import Order from '../models/Order.js'
import Product from '../models/Product.js'
import StoreSettings from '../models/StoreSettings.js'
import User from '../models/User.js'
import { getShippingSettings } from '../config/settings.js'
import { sendOrderAcceptedEmail } from '../services/emailService.js'

const ORDER_STATUS_TRANSITIONS = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'shipped', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
}

class OrderCreationError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function productLookup(productId) {
  const clauses = [{ slug: productId }]
  if (mongoose.isValidObjectId(productId)) clauses.push({ _id: productId })
  return { $or: clauses }
}

function getRequestFingerprint(request) {
  const fingerprintData = {
    user: request.user?._id.toString() || null,
    customerDetails: request.body.customerDetails,
    shippingAddress: request.body.shippingAddress,
    items: request.body.items,
    paymentMethod: request.body.paymentMethod || 'bank_transfer',
  }
  return createHash('sha256').update(JSON.stringify(fingerprintData)).digest('hex')
}

async function respondWithExistingOrder(response, idempotencyKey, fingerprint) {
  const existingOrder = await Order.findOne({ idempotencyKey }).select('+requestFingerprint').lean()
  if (!existingOrder) return false

  if (existingOrder.requestFingerprint !== fingerprint) {
    response.status(409).json({ message: 'This Idempotency-Key was already used for a different order.' })
    return true
  }

  const { requestFingerprint, ...order } = existingOrder
  response.status(200).json({ order })
  return true
}

function isTransactionUnavailable(error) {
  return error.code === 20 && /transaction/i.test(error.message || '')
    || /Transaction numbers are only allowed on a replica set member or mongos/i.test(error.message || '')
}

export async function createOrder(request, response) {
  const idempotencyKey = request.idempotencyKey
  const fingerprint = getRequestFingerprint(request)
  if (await respondWithExistingOrder(response, idempotencyKey, fingerprint)) return
  const paymentMethod = request.body.paymentMethod || 'bank_transfer'
  if (paymentMethod === 'mobile_money') {
    const settings = await StoreSettings.findOne({ singleton: 'bagora' }).select('mobileMoney').lean()
    const mobileMoney = settings?.mobileMoney
    if (!mobileMoney?.provider || !mobileMoney.accountName || !mobileMoney.phoneNumber) {
      return response.status(409).json({ message: 'Mobile money payment is not configured.' })
    }
  }

  const identifiers = [...new Set(request.body.items.map(item => item.productId))]
  const query = { $or: identifiers.flatMap(productId => productLookup(productId).$or) }
  const session = await mongoose.startSession()
  let order
  let transactionError

  try {
    await session.withTransaction(async () => {
      const inventory = await Product.find(query).session(session)
      const byIdentifier = new Map()
      for (const product of inventory) {
        byIdentifier.set(product.slug, product)
        byIdentifier.set(product.id, product)
      }

      const requestedProducts = new Map()
      for (const item of request.body.items) {
        const product = byIdentifier.get(item.productId)
        if (!product) throw new OrderCreationError(400, `Product "${item.productId}" is no longer available.`)
        const key = product.id
        const requested = requestedProducts.get(key) || { product, quantity: 0 }
        requested.quantity += item.quantity
        requestedProducts.set(key, requested)
      }

      const lines = []
      for (const { product, quantity } of requestedProducts.values()) {
        if (quantity > 99) throw new OrderCreationError(400, 'A product quantity cannot exceed 99.')
        if (product.stock < quantity) throw new OrderCreationError(409, `${product.name} does not have enough stock for this order.`)
        lines.push({
          product: product._id,
          name: product.name,
          image: product.images[0],
          price: product.price,
          quantity,
        })
      }

      for (const { product, quantity } of requestedProducts.values()) {
        const result = await Product.updateOne(
          { _id: product._id, stock: { $gte: quantity } },
          { $inc: { stock: -quantity } },
          { session },
        )
        if (result.matchedCount !== 1) {
          throw new OrderCreationError(409, `${product.name} does not have enough stock for this order.`)
        }
      }

      const subtotal = Math.round(lines.reduce((sum, line) => sum + line.price * line.quantity, 0) * 100) / 100
      const { fee, freeThreshold } = getShippingSettings()
      const shipping = subtotal >= freeThreshold ? 0 : fee
      const orderData = {
        ...(request.user ? { user: request.user._id } : {}),
        idempotencyKey,
        requestFingerprint: fingerprint,
        customerDetails: request.body.customerDetails,
        shippingAddress: request.body.shippingAddress,
        products: lines,
        subtotal,
        shipping,
        total: Math.round((subtotal + shipping) * 100) / 100,
        currency: 'ETB',
        manualPayment: { method: paymentMethod },
      }
      const [createdOrder] = await Order.create([orderData], { session })
      order = createdOrder
    })
  } catch (error) {
    transactionError = error
  } finally {
    await session.endSession()
  }

  if (transactionError) {
    if (transactionError.code === 11000 || transactionError instanceof OrderCreationError && transactionError.status === 409) {
      if (await respondWithExistingOrder(response, idempotencyKey, fingerprint)) return
    }
    if (transactionError instanceof OrderCreationError) {
      return response.status(transactionError.status).json({ message: transactionError.message })
    }
    if (isTransactionUnavailable(transactionError)) {
      return response.status(503).json({
        message: 'Order placement requires MongoDB transactions. Configure MongoDB as a replica set or sharded cluster and try again.',
      })
    }
    throw transactionError
  }

  const responseOrder = order.toObject()
  delete responseOrder.idempotencyKey
  delete responseOrder.requestFingerprint
  return response.status(201).json({ order: responseOrder })
}

export async function listMyOrders(request, response) {
  const orders = await Order.find({ user: request.user._id }).sort({ createdAt: -1 }).lean()
  return response.json({ orders })
}

export async function listAllOrders(request, response) {
  const page = request.query.page || 1
  const limit = request.query.limit || 20
  const skip = (page - 1) * limit
  const filter = {}

  filter.archivedAt = request.query.archived === 'true' ? { $ne: null } : null
  if (request.query.orderStatus) filter.orderStatus = request.query.orderStatus
  if (request.query.paymentStatus) filter.paymentStatus = request.query.paymentStatus
  const startDate = request.query.startDate ? new Date(request.query.startDate) : null
  const endDate = request.query.endDate ? new Date(request.query.endDate) : null
  if (startDate && endDate && startDate > endDate) {
    return response.status(400).json({ message: 'The start date must be on or before the end date.' })
  }
  if (request.query.startDate || request.query.endDate) {
    const createdAt = {}
    if (startDate) createdAt.$gte = startDate
    if (endDate) {
      endDate.setUTCHours(23, 59, 59, 999)
      createdAt.$lte = endDate
    }
    filter.createdAt = createdAt
  }
  if (request.query.search) {
    const search = request.query.search.trim()
    const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    const conditions = [
      { 'customerDetails.name': pattern },
      { 'customerDetails.email': pattern },
    ]
    if (mongoose.isValidObjectId(search)) conditions.push({ _id: search })
    const matchingUsers = await User.find({
      role: 'customer',
      $or: [{ name: pattern }, { email: pattern }],
    }).select('_id').lean()
    if (matchingUsers.length) conditions.push({ user: { $in: matchingUsers.map(user => user._id) } })
    filter.$or = conditions
  }

  const [orders, total] = await Promise.all([
    Order.find(filter).select('+archivedAt').populate('user', 'name email').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ])
  return response.json({
    orders,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  })
}

export async function setOrderArchived(request, response) {
  const order = await Order.findById(request.params.id).select('+archivedAt +archivedBy')
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })

  if (request.body.archived) {
    order.archivedAt = new Date()
    order.archivedBy = request.user._id
  } else {
    order.archivedAt = undefined
    order.archivedBy = undefined
  }
  await order.save()
  return response.json({ order })
}

export async function archiveOrders(request, response) {
  const { orderIds } = request.body
  const eligibleOrders = await Order.find({
    _id: { $in: orderIds },
    archivedAt: null,
  }).select('_id').lean()

  if (eligibleOrders.length !== orderIds.length) {
    return response.status(409).json({ message: 'Only active orders can be archived. Refresh the list and try again.' })
  }

  const result = await Order.updateMany(
    { _id: { $in: orderIds }, archivedAt: null },
    { $set: { archivedAt: new Date(), archivedBy: request.user._id } },
  )
  if (result.modifiedCount !== orderIds.length) {
    return response.status(409).json({ message: 'Some orders changed before they could be archived. Refresh the list and try again.' })
  }

  return response.json({ archivedCount: result.modifiedCount })
}

export async function updateOrderStatus(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (order.orderStatus === request.body.status) return response.json({ order })
  if (!ORDER_STATUS_TRANSITIONS[order.orderStatus]?.includes(request.body.status)) {
    return response.status(409).json({ message: `An order cannot move from ${order.orderStatus} to ${request.body.status}.` })
  }
  if (request.body.status === 'cancelled' && order.paymentStatus === 'paid') {
    order.refundRequired = true
  }
  order.orderStatus = request.body.status
  await order.save()
  return response.json({ order })
}

export async function submitManualPaymentProof(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (order.user && (!request.user || order.user.toString() !== request.user._id.toString())) {
    return response.status(403).json({ message: 'You cannot modify this order.' })
  }
  if (!order.user && request.body.email?.toLowerCase() !== order.customerDetails.email) {
    return response.status(403).json({ message: 'Enter the email address used at checkout.' })
  }
  if (!request.file) return response.status(400).json({ message: 'Upload the payment screenshot.' })
  if (order.paymentStatus === 'paid') {
    return response.status(409).json({ message: 'This payment has already been verified.' })
  }
  order.paymentStatus = 'pending'
  order.manualPayment.reference = request.body.reference
  order.manualPayment.screenshotPath = request.file.path
  order.manualPayment.screenshotMimeType = request.file.mimetype
  order.manualPayment.submittedAt = new Date()
  await order.save()
  return response.status(200).json({ order: order.toObject(), message: 'Payment screenshot submitted for admin review.' })
}

export async function approveManualPayment(request, response) {
  const order = await Order.findById(request.params.id).select('+manualPayment.screenshotPath')
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (!order.manualPayment?.reference || !order.manualPayment?.screenshotPath) {
    return response.status(409).json({ message: 'The customer must submit payment proof first.' })
  }
  if (order.paymentStatus === 'paid') return response.json({ order })
  order.paymentStatus = 'paid'
  order.manualPayment.reviewedAt = new Date()
  order.manualPayment.reviewedBy = request.user._id
  await order.save()
  return response.json({ order })
}

export async function rejectManualPayment(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (order.orderStatus !== 'pending') {
    return response.status(409).json({ message: 'Only pending orders can have payment rejected.' })
  }
  order.paymentStatus = 'failed'
  order.manualPayment.reviewedAt = new Date()
  order.manualPayment.reviewedBy = request.user._id
  await order.save()
  return response.json({ order })
}

export async function getManualPaymentProof(request, response) {
  const order = await Order.findById(request.params.id).select('+manualPayment.screenshotPath')
  if (!order?.manualPayment?.screenshotPath) {
    return response.status(404).json({ message: 'No payment screenshot is available.' })
  }
  return response.sendFile(path.basename(order.manualPayment.screenshotPath), {
    root: path.resolve(process.cwd(), 'uploads', 'payment-proofs'),
  })
}

export async function markRefunded(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (!order.refundRequired) return response.status(409).json({ message: 'This order does not require a refund.' })
  order.paymentStatus = 'refunded'
  order.refundRequired = false
  await order.save()
  return response.json({ order })
}

export async function confirmOrder(request, response) {
  const deliveryDate = new Date(`${request.body.deliveryDate}T00:00:00.000Z`)
  if (!Number.isFinite(deliveryDate.getTime())) {
    return response.status(400).json({ message: 'Choose a valid delivery date.' })
  }
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  if (deliveryDate < today) {
    return response.status(400).json({ message: 'The delivery date cannot be in the past.' })
  }

  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (order.paymentStatus !== 'paid') {
    return response.status(409).json({ message: 'Only an approved and paid order can be confirmed.' })
  }
  if (!['pending', 'confirmed', 'processing', 'shipped'].includes(order.orderStatus)) {
    return response.status(409).json({ message: `A ${order.orderStatus} order cannot be confirmed or rescheduled.` })
  }

  const previousDeliveryDate = order.deliveryDate?.toISOString().slice(0, 10)
  if (order.orderStatus === 'pending') order.orderStatus = 'confirmed'
  order.deliveryDate = deliveryDate
  const firstConfirmation = previousDeliveryDate === undefined
  const deliveryDateChanged = previousDeliveryDate !== deliveryDate.toISOString().slice(0, 10)
  if (firstConfirmation || deliveryDateChanged) {
    order.emailNotification.status = 'pending'
  }
  await order.save()

  if (order.emailNotification.status === 'pending') {
    order.emailNotification.attempts += 1
    try {
      await sendOrderAcceptedEmail(order)
      order.emailNotification.status = 'sent'
      order.emailNotification.sentAt = new Date()
      order.emailNotification.lastDeliveryDate = deliveryDate
      order.emailNotification.lastError = undefined
    } catch (error) {
      order.emailNotification.status = 'failed'
      order.emailNotification.lastError = error.message
      await order.save()
      return response.json({ order, message: 'The order was confirmed, but the acceptance email could not be sent. It will be retried.' })
    }
    await order.save()
  }
  return response.json({ order })
}

export async function retryFailedAcceptanceEmails() {
  const orders = await Order.find({
    orderStatus: { $in: ['confirmed', 'processing', 'shipped', 'delivered'] },
    'emailNotification.status': { $in: ['pending', 'failed'] },
  }).limit(50)
  for (const order of orders) {
    order.emailNotification.attempts += 1
    try {
      await sendOrderAcceptedEmail(order)
      order.emailNotification.status = 'sent'
      order.emailNotification.sentAt = new Date()
      order.emailNotification.lastDeliveryDate = order.deliveryDate
      order.emailNotification.lastError = undefined
    } catch (error) {
      order.emailNotification.status = 'failed'
      order.emailNotification.lastError = error.message
    }
    await order.save()
  }
}
