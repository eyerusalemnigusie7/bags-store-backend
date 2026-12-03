import { createHash } from 'node:crypto'
import path from 'node:path'
import { unlink } from 'node:fs/promises'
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
  shipped: ['delivered', 'delivery_refused', 'cancelled'],
  delivered: [],
  delivery_refused: [],
  cancelled: [],
}
const SPLIT_PAYMENT_OPTION = 'half_advance_on_delivery'

function toCents(amount) {
  return Math.round(Number(amount) * 100)
}

function expectedAdvanceAmount(order) {
  return order.advanceAmount ?? order.total
}

async function removePaymentProof(filePath) {
  if (!filePath) return
  const proofDirectory = path.resolve(process.cwd(), 'uploads', 'payment-proofs')
  const resolvedPath = path.resolve(filePath)
  if (path.dirname(resolvedPath) !== proofDirectory) {
    throw new Error('The payment proof path is outside the configured proof directory.')
  }
  try {
    await unlink(resolvedPath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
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
    paymentOption: request.body.paymentOption,
    paymentReference: request.body.reference?.trim() || null,
  }
  return createHash('sha256').update(JSON.stringify(fingerprintData)).digest('hex')
}

async function respondWithExistingOrder(response, idempotencyKey, fingerprint, uploadedProofPath) {
  const existingOrder = await Order.findOne({ idempotencyKey }).select('+requestFingerprint').lean()
  if (!existingOrder) return false

  await removePaymentProof(uploadedProofPath)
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
  if (await respondWithExistingOrder(response, idempotencyKey, fingerprint, request.file?.path)) return
  const paymentMethod = request.body.paymentMethod || 'bank_transfer'
  if (paymentMethod === 'mobile_money') {
    const settings = await StoreSettings.findOne({ singleton: 'bagora' }).select('mobileMoney').lean()
    const mobileMoney = settings?.mobileMoney
    if (!mobileMoney?.provider || !mobileMoney.accountName || !mobileMoney.phoneNumber) {
      await removePaymentProof(request.file?.path)
      return response.status(409).json({ message: 'Mobile money payment is not configured.' })
    }
  }

  const identifiers = [...new Set(request.body.items.map(item => item.productId))]
  const query = { $or: identifiers.flatMap(productId => productLookup(productId).$or) }
  let session
  let order
  let transactionError

  try {
    session = await mongoose.startSession()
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
      const total = Math.round((subtotal + shipping) * 100) / 100
      const totalCents = toCents(total)
      const advanceCents = request.body.paymentOption === SPLIT_PAYMENT_OPTION
        ? Math.round(totalCents / 2)
        : totalCents
      if (!request.file) throw new OrderCreationError(400, 'Upload a screenshot of the transfer.')
      const orderData = {
        ...(request.user ? { user: request.user._id } : {}),
        idempotencyKey,
        requestFingerprint: fingerprint,
        customerDetails: request.body.customerDetails,
        shippingAddress: request.body.shippingAddress,
        products: lines,
        subtotal,
        shipping,
        total,
        currency: 'ETB',
        paymentOption: request.body.paymentOption,
        advanceAmount: advanceCents / 100,
        balanceDue: (totalCents - advanceCents) / 100,
        manualPayment: {
          method: paymentMethod,
          ...(request.body.reference?.trim() ? { reference: request.body.reference.trim() } : {}),
          amountSubmitted: advanceCents / 100,
          screenshotPath: request.file.path,
          screenshotMimeType: request.file.mimetype,
          submittedAt: new Date(),
        },
      }
      const [createdOrder] = await Order.create([orderData], { session })
      order = createdOrder
    })
  } catch (error) {
    transactionError = error
  } finally {
    await session?.endSession()
  }

  if (transactionError) {
    if (transactionError.code === 11000 || transactionError instanceof OrderCreationError && transactionError.status === 409) {
      if (await respondWithExistingOrder(response, idempotencyKey, fingerprint, request.file?.path)) return
    }
    await removePaymentProof(request.file?.path)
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
  delete responseOrder.manualPayment?.screenshotPath
  delete responseOrder.manualPayment?.screenshotMimeType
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
  if (request.query.paymentOption) filter.paymentOption = request.query.paymentOption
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
    Order.find(filter).select('+archivedAt')
      .populate('user', 'name email')
      .populate('deliveryPayment.collectedBy', 'name')
      .populate('deliveryRefusal.recordedBy', 'name')
      .sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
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

export async function archiveAllOrders(request, response) {
  const result = await Order.updateMany(
    { archivedAt: null },
    { $set: { archivedAt: new Date(), archivedBy: request.user._id } },
  )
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
  const order = await Order.findById(request.params.id).select('+manualPayment.screenshotPath')
  if (!order) {
    await removePaymentProof(request.file?.path)
    return response.status(404).json({ message: 'We could not find that order.' })
  }
  if (order.user && (!request.user || order.user.toString() !== request.user._id.toString())) {
    await removePaymentProof(request.file?.path)
    return response.status(403).json({ message: 'You cannot modify this order.' })
  }
  if (!order.user && request.body.email?.toLowerCase() !== order.customerDetails.email) {
    await removePaymentProof(request.file?.path)
    return response.status(403).json({ message: 'Enter the email address used at checkout.' })
  }
  if (!request.file) return response.status(400).json({ message: 'Upload the payment screenshot.' })
  if (toCents(request.body.amount) !== toCents(expectedAdvanceAmount(order))) {
    await removePaymentProof(request.file.path)
    return response.status(409).json({ message: `The payment amount must be ETB ${expectedAdvanceAmount(order).toFixed(2)}.` })
  }
  if (order.orderStatus !== 'pending' || !['pending', 'failed'].includes(order.paymentStatus)) {
    await removePaymentProof(request.file.path)
    return response.status(409).json({ message: 'Payment proof cannot be submitted for this order.' })
  }
  if (order.paymentStatus === 'pending' && order.manualPayment?.submittedAt) {
    await removePaymentProof(request.file.path)
    return response.status(409).json({ message: 'Payment proof has already been submitted and is awaiting review.' })
  }

  const previousProofPath = order.manualPayment?.screenshotPath
  const filter = { _id: order._id, orderStatus: 'pending', paymentStatus: order.paymentStatus }
  if (order.paymentStatus === 'pending') filter['manualPayment.submittedAt'] = { $exists: false }
  const updatedOrder = await Order.findOneAndUpdate(filter, {
    $set: {
      paymentStatus: 'pending',
      'manualPayment.reference': request.body.reference,
      'manualPayment.amountSubmitted': expectedAdvanceAmount(order),
      'manualPayment.screenshotPath': request.file.path,
      'manualPayment.screenshotMimeType': request.file.mimetype,
      'manualPayment.submittedAt': new Date(),
    },
    $unset: {
      'manualPayment.amountReceived': 1,
      'manualPayment.reviewedAt': 1,
      'manualPayment.reviewedBy': 1,
    },
  }, { new: true, runValidators: true })

  if (!updatedOrder) {
    await removePaymentProof(request.file.path)
    return response.status(409).json({ message: 'Payment proof was already submitted or the order changed. Refresh and try again.' })
  }
  if (previousProofPath && previousProofPath !== request.file.path) {
    await removePaymentProof(previousProofPath)
  }
  return response.status(200).json({ order: updatedOrder.toObject(), message: 'Payment screenshot submitted for admin review.' })
}

export async function approveManualPayment(request, response) {
  const order = await Order.findById(request.params.id).select('+manualPayment.screenshotPath')
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (!order.manualPayment?.screenshotPath || !order.manualPayment?.submittedAt || order.paymentStatus !== 'pending') {
    return response.status(409).json({ message: 'The customer must submit payment proof first.' })
  }
  order.manualPayment.amountReceived = expectedAdvanceAmount(order)
  order.paymentStatus = order.paymentOption === SPLIT_PAYMENT_OPTION ? 'partially_paid' : 'paid'
  order.manualPayment.reviewedAt = new Date()
  order.manualPayment.reviewedBy = request.user._id
  await order.save()
  return response.json({ order })
}

export async function collectDeliveryPayment(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (
    order.paymentOption !== SPLIT_PAYMENT_OPTION
    || order.paymentStatus !== 'partially_paid'
    || order.orderStatus !== 'delivered'
  ) {
    return response.status(409).json({ message: 'Only delivered, partially paid orders can have a delivery payment recorded.' })
  }
  if (toCents(request.body.amount) !== toCents(order.balanceDue)) {
    return response.status(409).json({ message: `The amount collected must be ETB ${order.balanceDue.toFixed(2)}.` })
  }

  const collectedAt = new Date()
  const updatedOrder = await Order.findOneAndUpdate({
    _id: order._id,
    paymentOption: SPLIT_PAYMENT_OPTION,
    paymentStatus: 'partially_paid',
    orderStatus: 'delivered',
    'deliveryPayment.collectedAt': { $exists: false },
  }, {
    $set: {
      paymentStatus: 'paid',
      'deliveryPayment.amount': order.balanceDue,
      'deliveryPayment.collectedAt': collectedAt,
      'deliveryPayment.collectedBy': request.user._id,
    },
  }, { new: true, runValidators: true })
  if (!updatedOrder) {
    return response.status(409).json({ message: 'The delivery payment was already recorded or the order changed. Refresh and try again.' })
  }
  return response.json({ order: updatedOrder })
}

export async function recordDeliveryRefusal(request, response) {
  const order = await Order.findById(request.params.id)
  if (!order) return response.status(404).json({ message: 'We could not find that order.' })
  if (
    order.paymentOption !== SPLIT_PAYMENT_OPTION
    || order.paymentStatus !== 'partially_paid'
    || order.orderStatus !== 'shipped'
  ) {
    return response.status(409).json({ message: 'Only shipped, partially paid orders can be recorded as delivery refused.' })
  }
  const updatedOrder = await Order.findOneAndUpdate({
    _id: order._id,
    paymentOption: SPLIT_PAYMENT_OPTION,
    paymentStatus: 'partially_paid',
    orderStatus: 'shipped',
  }, {
    $set: {
      orderStatus: 'delivery_refused',
      'deliveryRefusal.recordedAt': new Date(),
      'deliveryRefusal.recordedBy': request.user._id,
    },
  }, { new: true, runValidators: true })
  if (!updatedOrder) {
    return response.status(409).json({ message: 'The delivery refusal was already recorded or the order changed. Refresh and try again.' })
  }
  return response.json({ order: updatedOrder })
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
  const approvedPayment = order.paymentStatus === 'paid'
    || (order.paymentOption === SPLIT_PAYMENT_OPTION && order.paymentStatus === 'partially_paid')
  if (!approvedPayment) {
    return response.status(409).json({ message: 'Only an approved payment can be confirmed.' })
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
