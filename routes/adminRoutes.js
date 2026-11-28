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
import Category from '../models/Category.js'
import { requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

const inventoryStatuses = ['all', 'low', 'out', 'in-stock']

export function registerAdminRoutes(router) {
  router.use(requireAuth, requireAdmin)
  router.get('/dashboard', asyncHandler(getDashboard))
  router.get('/settings', asyncHandler(getAdminSettings))
  router.put('/payment-settings',
    body('bankName').isString().trim().isLength({ min: 2, max: 120 }),
    body('accountName').isString().trim().isLength({ min: 2, max: 120 }),
    body('accountNumber').isString().trim().isLength({ min: 2, max: 120 }),
    body('instructions').isString().trim().isLength({ min: 1, max: 500 }),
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
