import { body, param } from 'express-validator'
import { createCategory, deleteCategory, listCategories, updateCategory } from '../controllers/categoryController.js'
import { requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

function categoryFields() {
  return [
    body('name').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Enter a category name between 2 and 60 characters.'),
    body('image').isString().trim().isLength({ max: 2048 }).isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('Provide a valid HTTP(S) category image URL.'),
  ]
}

export function registerCategoryRoutes(router) {
  router.get('/', asyncHandler(listCategories))
  router.post('/',
    requireAuth, requireAdmin,
    ...categoryFields(),
    validateRequest,
    asyncHandler(createCategory),
  )
  router.put('/:id',
    requireAuth, requireAdmin,
    param('id').isMongoId().withMessage('A valid category ID is required.'),
    ...categoryFields(),
    validateRequest,
    asyncHandler(updateCategory),
  )
  router.delete('/:id',
    requireAuth, requireAdmin,
    param('id').isMongoId().withMessage('A valid category ID is required.'),
    validateRequest,
    asyncHandler(deleteCategory),
  )
  return router
}
