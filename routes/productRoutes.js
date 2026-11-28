import { body, param, query } from 'express-validator'
import Category from '../models/Category.js'
import { createProduct, deleteProduct, getProduct, getProductBySlug, listProducts, updateProduct } from '../controllers/productController.js'
import { requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

const productIdentifier = param('id').trim().isLength({ min: 1, max: 120 })
  .matches(/^(?:[a-f\d]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/i)
  .withMessage('A valid product ID is required.')

function productValidators(required) {
  return [
    body('slug', 'Slug must contain 1 to 120 lowercase letters, numbers, or hyphen groups.')
      .if((value, { req }) => req.body.slug !== undefined)
      .isString().trim().isLength({ min: 1, max: 120 })
      .matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .customSanitizer(value => value.toLowerCase()),
    body('name', 'Enter a product name between 2 and 120 characters.').if((value, { req }) => required || value !== undefined).isString().trim().isLength({ min: 2, max: 120 }),
    body('description', 'Description must be between 10 and 2000 characters.').if((value, { req }) => required || value !== undefined).isString().trim().isLength({ min: 10, max: 2000 }),
    body('price', 'Price must be a positive number.').if((value, { req }) => required || value !== undefined).isFloat({ min: 0.01, max: 1000000 }).toFloat(),
    body('category', 'Choose a supported product category.')
      .if((value, { req }) => required || value !== undefined)
      .isString().trim().isLength({ min: 2, max: 60 })
      .custom(async value => {
        if (!await Category.exists({ name: value })) throw new Error('Choose a supported product category.')
        return true
      }),
    body('images', 'Provide at least one valid product image URL.').if((value, { req }) => required || value !== undefined).isArray({ min: 1, max: 10 }),
    body('images.*', 'Product images must be HTTP(S) URLs.').if((value, { req }) => required || req.body.images !== undefined).isURL({ protocols: ['http', 'https'], require_protocol: true }),
    body('colors', 'Colors must be a list of up to 20 names.').if((value, { req }) => value !== undefined).isArray({ max: 20 }),
    body('colors.*').if((value, { req }) => req.body.colors !== undefined).isString().trim().isLength({ min: 1, max: 40 }),
    body('stock', 'Stock must be a non-negative integer.').if((value, { req }) => required || value !== undefined).isInt({ min: 0, max: 100000 }).toInt(),
    body('rating', 'Rating must be between 0 and 5.').if((value, { req }) => value !== undefined).isFloat({ min: 0, max: 5 }).toFloat(),
    body('featured', 'Featured must be a boolean.').if((value, { req }) => value !== undefined).isBoolean().toBoolean(),
    body('isNewArrival', 'New arrival must be a boolean.').if((value, { req }) => value !== undefined).isBoolean().toBoolean(),
  ]
}

export function registerProductRoutes(router) {
  router.get('/',
    query('category').optional().isString().trim().isLength({ min: 2, max: 60 }).custom(async value => {
      if (!await Category.exists({ name: value })) throw new Error('Choose a supported product category.')
      return true
    }),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('sort').optional().isIn(['price-asc', 'price-desc', 'newest', 'rating']),
    query('featured').optional().isBoolean().toBoolean(),
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    validateRequest,
    asyncHandler(listProducts),
  )
  router.get('/slug/:slug',
    param('slug').trim().isLength({ min: 1, max: 120 })
      .matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i)
      .withMessage('A valid product slug is required.')
      .customSanitizer(value => value.toLowerCase()),
    validateRequest,
    asyncHandler(getProductBySlug),
  )
  router.get('/:id', productIdentifier, validateRequest, asyncHandler(getProduct))
  router.post('/', requireAuth, requireAdmin, productValidators(true), validateRequest, asyncHandler(createProduct))
  router.put('/:id', requireAuth, requireAdmin, productIdentifier,
    body().custom((_, { req }) => ['slug', 'name', 'description', 'price', 'category', 'images', 'colors', 'stock', 'rating', 'featured', 'isNewArrival']
      .some(field => req.body[field] !== undefined))
      .withMessage('Provide at least one product field to update.'),
    ...productValidators(false), validateRequest, asyncHandler(updateProduct))
  router.delete('/:id', requireAuth, requireAdmin, productIdentifier, validateRequest, asyncHandler(deleteProduct))
  return router
}
