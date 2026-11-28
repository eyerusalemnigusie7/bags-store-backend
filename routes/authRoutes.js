import { body, validationResult } from 'express-validator'
import { getCurrentUser, login, register } from '../controllers/authController.js'
import { requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

const validEmail = body('email').trim().isEmail().withMessage('Enter a valid email address.')
  .normalizeEmail({ gmail_remove_dots: false })
const validPassword = body('password').isString().isLength({ min: 8, max: 72 })
  .withMessage('Password must contain between 8 and 72 characters.')
  .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
  .withMessage('Password must not exceed 72 bytes.')

export function registerAuthRoutes(router) {
  router.post('/register',
    body('name').isString().trim().isLength({ min: 2, max: 80 }).withMessage('Name must contain between 2 and 80 characters.'),
    validEmail,
    validPassword,
    validateRequest,
    asyncHandler(register),
  )
  router.post('/login',
    validEmail,
    body('password').isString().notEmpty().withMessage('Enter your password.'),
    validateRequest,
    asyncHandler(login),
  )
  router.get('/me', requireAuth, asyncHandler(getCurrentUser))
  return router
}
