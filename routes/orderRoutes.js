import { body, param, query } from 'express-validator'
import multer from 'multer'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { validationResult } from 'express-validator'
import {
  archiveAllOrders,
  archiveOrders,
  approveManualPayment,
  collectDeliveryPayment,
  confirmOrder,
  createOrder,
  getManualPaymentProof,
  listAllOrders,
  listMyOrders,
  markRefunded,
  recordDeliveryRefusal,
  rejectManualPayment,
  setOrderArchived,
  submitManualPaymentProof,
  updateOrderStatus,
} from '../controllers/orderController.js'
import { optionalAuth, requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'
import { getPaymentSettings } from '../controllers/adminController.js'

function validateCustomerDetails() {
  return [
    body('customerDetails.name').isString().trim().isLength({ min: 2, max: 80 }).withMessage('Enter your full name.'),
    body('customerDetails.email').isEmail().normalizeEmail({ gmail_remove_dots: false }).withMessage('Enter a valid contact email.'),
    body('customerDetails.phone').isString().trim().isLength({ min: 7, max: 30 }).withMessage('Enter a valid phone number.'),
    body('shippingAddress.address').isString().trim().isLength({ min: 3, max: 200 }).withMessage('Enter a delivery address.'),
    body('shippingAddress.city').isString().trim().isLength({ min: 2, max: 100 }).withMessage('Enter a city.'),
  ]
}

const proofDirectory = path.resolve(process.cwd(), 'uploads', 'payment-proofs')
fs.mkdirSync(proofDirectory, { recursive: true })
const proofUpload = multer({
  storage: multer.diskStorage({
    destination: proofDirectory,
    filename: (request, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase()
      callback(null, `${crypto.randomBytes(24).toString('hex')}${extension}`)
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (request, file, callback) => {
    callback(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype))
  },
})

function validatePaymentProofRequest(request, response, next) {
  const result = validationResult(request)
  if (result.isEmpty()) return next()

  const payload = {
    message: 'Please correct the highlighted information.',
    errors: result.array().map(({ path, msg }) => ({ field: path, message: msg })),
  }
  if (!request.file) return response.status(400).json(payload)
  return fs.unlink(request.file.path, error => {
    if (error && error.code !== 'ENOENT') return next(error)
    return response.status(400).json(payload)
  })
}

function parseOrderMultipartFields(request, response, next) {
  for (const field of ['customerDetails', 'shippingAddress', 'items']) {
    if (typeof request.body[field] !== 'string') continue
    try {
      request.body[field] = JSON.parse(request.body[field])
    } catch {
      if (!request.file) return response.status(400).json({ message: `Enter valid ${field} checkout details.` })
      return fs.unlink(request.file.path, error => {
        if (error && error.code !== 'ENOENT') return next(error)
        return response.status(400).json({ message: `Enter valid ${field} checkout details.` })
      })
    }
  }
  return next()
}

function validateOrderCreationRequest(request, response, next) {
  const result = validationResult(request)
  const errors = result.array().map(({ path, msg }) => ({ field: path, message: msg }))
  if (!request.file) errors.push({ field: 'screenshot', message: 'Upload a screenshot of the transfer.' })
  if (!errors.length) return next()

  const payload = { message: 'Please correct the highlighted information.', errors }
  if (!request.file) return response.status(400).json(payload)
  return fs.unlink(request.file.path, error => {
    if (error && error.code !== 'ENOENT') return next(error)
    return response.status(400).json(payload)
  })
}

export function registerOrderRoutes(router) {
  router.get('/payment-settings', asyncHandler(getPaymentSettings))
  router.post('/:id/payment-proof',
    optionalAuth,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    proofUpload.single('screenshot'),
    body('reference').optional({ checkFalsy: true }).isString().trim().isLength({ min: 4, max: 120 }).withMessage('Enter a transfer reference using 4 to 120 characters.'),
    body('amount')
      .isFloat({ min: 0.01 })
      .custom(value => /^\d+(?:\.\d{1,2})?$/.test(String(value)))
      .withMessage('Enter the amount transferred using no more than two decimal places.'),
    body('email').optional().isEmail().normalizeEmail({ gmail_remove_dots: false }),
    validatePaymentProofRequest,
    asyncHandler(submitManualPaymentProof),
  )
  router.put('/:id/payment/approve',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(approveManualPayment),
  )
  router.put('/:id/payment/reject',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(rejectManualPayment),
  )
  router.put('/:id/payment/refund',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(markRefunded),
  )
  router.put('/:id/payment/delivery-collection',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    body('amount')
      .isFloat({ min: 0.01 })
      .custom(value => /^\d+(?:\.\d{1,2})?$/.test(String(value)))
      .withMessage('Enter the amount collected using no more than two decimal places.'),
    validateRequest,
    asyncHandler(collectDeliveryPayment),
  )
  router.put('/:id/delivery-refusal',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(recordDeliveryRefusal),
  )
  router.get('/:id/payment-proof',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(getManualPaymentProof),
  )
  router.post('/',
    optionalAuth,
    (request, response, next) => {
      const key = request.get('Idempotency-Key')
      if (typeof key !== 'string' || key.trim().length < 16 || key.trim().length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key.trim())) {
        return response.status(400).json({ message: 'A valid Idempotency-Key header is required.' })
      }
      request.idempotencyKey = key.trim()
      return next()
    },
    proofUpload.single('screenshot'),
    parseOrderMultipartFields,
    ...validateCustomerDetails(),
    body('items').isArray({ min: 1, max: 20 }).withMessage('Add at least one product to your order.'),
    body('paymentMethod').optional().isIn(['bank_transfer', 'mobile_money']).withMessage('Choose a supported manual payment method.'),
    body('paymentOption').isIn(['full_payment', 'half_advance_on_delivery']).withMessage('Choose a payment option.'),
    body('reference').optional({ checkFalsy: true }).isString().trim().isLength({ min: 4, max: 120 }).withMessage('Enter a transfer reference using 4 to 120 characters.'),
    body('items.*.productId').isString().trim().matches(/^(?:[a-f\d]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/i).withMessage('A valid product ID is required.'),
    body('items.*.quantity').isInt({ min: 1, max: 99 }).toInt().withMessage('Product quantity must be between 1 and 99.'),
    validateOrderCreationRequest,
    asyncHandler(createOrder),
  )
  router.get('/my-orders', requireAuth, asyncHandler(listMyOrders))
  router.get('/',
    requireAuth,
    requireAdmin,
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('orderStatus').optional().isIn(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'delivery_refused', 'cancelled']),
    query('paymentStatus').optional().isIn(['pending', 'partially_paid', 'paid', 'failed', 'refunded']),
    query('paymentOption').optional().isIn(['full_payment', 'half_advance_on_delivery']),
    query('archived').optional().isBoolean().withMessage('Choose whether to show archived orders.'),
    query('startDate').optional().isISO8601().withMessage('Enter a valid start date.'),
    query('endDate').optional().isISO8601().withMessage('Enter a valid end date.'),
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    validateRequest,
    asyncHandler(listAllOrders),
  )
  router.put('/archive',
    requireAuth,
    requireAdmin,
    body('orderIds')
      .isArray({ min: 1, max: 50 })
      .withMessage('Select between 1 and 50 orders.')
      .bail()
      .custom(orderIds => new Set(orderIds).size === orderIds.length)
      .withMessage('Each order can only be selected once.'),
    body('orderIds.*').isMongoId().withMessage('A valid order ID is required.'),
    validateRequest,
    asyncHandler(archiveOrders),
  )
  router.put('/archive-all',
    requireAuth,
    requireAdmin,
    asyncHandler(archiveAllOrders),
  )
  router.put('/:id/confirm',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    body('deliveryDate')
      .matches(/^\d{4}-\d{2}-\d{2}$/)
      .isISO8601({ strict: true, strictSeparator: true })
      .withMessage('Choose a valid delivery date.'),
    validateRequest,
    asyncHandler(confirmOrder),
  )
  router.put('/:id/status',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    body('status').isIn(['pending', 'processing', 'shipped', 'delivered', 'cancelled']).withMessage('Choose a supported order status.'),
    validateRequest,
    asyncHandler(updateOrderStatus),
  )
  router.put('/:id/archive',
    requireAuth,
    requireAdmin,
    param('id').isMongoId().withMessage('A valid order ID is required.'),
    body('archived').isBoolean().withMessage('Choose whether to archive or restore this order.'),
    validateRequest,
    asyncHandler(setOrderArchived),
  )
  return router
}
