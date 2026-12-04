import { body, param, query } from 'express-validator'
import {
  getAdminSettings,
  getCustomerDetails,
  getDashboard,
  getPaymentSettings,
  listCustomers,
  listInventory,
  updateInventory,
  updatePaymentSettings,
} from '../controllers/adminController.js'
import { updateCurrentUser } from '../controllers/authController.js'
import Category from '../models/Category.js'
import { requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

const inventoryStatuses = ['all', 'low', 'out', 'in-stock']

export function registerAdminRoutes(router) {
  router.use(requireAuth, requireAdmin)
  router.get('/dashboard', asyncHandler(getDashboard))
  router.get('/settings', asyncHandler(getAdminSettings))
  router.put('/account',
    body('currentPassword').isString().notEmpty().withMessage('Enter your current password.')
      .bail()
      .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
      .withMessage('Current password must not exceed 72 bytes.')
      .bail()
      .custom((_, { req }) => ['name', 'email', 'newPassword'].some(field => Object.hasOwn(req.body || {}, field)))
      .withMessage('Provide account details or a new password to update.'),
    body('name').optional().isString().withMessage('Name must be text.')
      .bail().trim().isLength({ min: 2, max: 80 }).withMessage('Name must contain between 2 and 80 characters.'),
    body('email').optional().isString().withMessage('Email must be text.')
      .bail().trim().isEmail().withMessage('Enter a valid email address.')
      .normalizeEmail({ gmail_remove_dots: false }),
    body('newPassword').optional().isString().isLength({ min: 8, max: 72 })
      .withMessage('New password must contain between 8 and 72 characters.')
      .bail()
      .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
      .withMessage('New password must not exceed 72 bytes.'),
    validateRequest,
    asyncHandler(updateCurrentUser),
  )
  router.put('/payment-settings',
    body('bankName').optional({ checkFalsy: true }).isString().trim().isLength({ min: 2, max: 120 }),
    body('accountName').optional({ checkFalsy: true }).isString().trim().isLength({ min: 2, max: 120 }),
    body('accountNumber').optional({ checkFalsy: true }).isString().trim().isLength({ min: 2, max: 120 }),
    body('instructions').optional({ checkFalsy: true }).isString().trim().isLength({ max: 500 }),
    body('mobileMoney').optional().isObject(),
    body('mobileMoney.provider').optional({ checkFalsy: true }).isString().trim().isLength({ min: 2, max: 80 }),
    body('mobileMoney.accountName').optional({ checkFalsy: true }).isString().trim().isLength({ min: 2, max: 120 }),
    body('mobileMoney.phoneNumber').optional({ checkFalsy: true }).isString().trim().isLength({ min: 7, max: 30 }),
    body('mobileMoney.instructions').optional({ checkFalsy: true }).isString().trim().isLength({ max: 500 }),
    validateRequest,
    asyncHandler(updatePaymentSettings),
  )
  router.get('/customers',
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    validateRequest,
    asyncHandler(listCustomers),
  )
  router.get('/customers/:id',
    param('id').isMongoId().withMessage('A valid customer ID is required.'),
    validateRequest,
    asyncHandler(getCustomerDetails),
  )
  router.get('/inventory',
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('category').optional().isString().trim().isLength({ min: 2, max: 60 }).custom(async value => {
      if (!await Category.exists({ name: value })) throw new Error('Choose a supported product category.')
      return true
    }),
    query('status').optional().isIn(inventoryStatuses),
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    validateRequest,
    asyncHandler(listInventory),
  )
  router.put('/inventory/:id',
    param('id').isMongoId().withMessage('A valid product ID is required.'),
    body('stock').isInt({ min: 0, max: 100000 }).toInt().withMessage('Stock must be a non-negative integer.'),
    validateRequest,
    asyncHandler(updateInventory),
  )
  return router
}
