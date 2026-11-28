import { validationResult } from 'express-validator'

export default function validateRequest(request, response, next) {
  const result = validationResult(request)
  if (!result.isEmpty()) {
    return response.status(400).json({
      message: 'Please correct the highlighted information.',
      errors: result.array().map(({ path, msg }) => ({ field: path, message: msg })),
    })
  }
  return next()
}
