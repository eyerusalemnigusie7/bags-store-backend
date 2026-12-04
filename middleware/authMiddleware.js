import jwt from 'jsonwebtoken'
import User from '../models/User.js'
import { getJwtSecret } from '../config/settings.js'

export async function requireAuth(request, response, next) {
  const authorization = request.get('authorization') || ''
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) {
    return response.status(401).json({ message: 'Sign in to continue.' })
  }

  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] })
    const user = await User.findById(payload.sub).select('_id name email role tokenVersion')
    if (!user) return response.status(401).json({ message: 'This account is no longer available.' })
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      return response.status(401).json({ message: 'Your password changed. Please sign in again.' })
    }
    request.user = user
    return next()
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      return response.status(401).json({ message: 'Your session has expired. Please sign in again.' })
    }
    return next(error)
  }
}

export function optionalAuth(request, response, next) {
  if (!request.get('authorization')) return next()
  return requireAuth(request, response, next)
}

export function requireAdmin(request, response, next) {
  if (request.user?.role !== 'admin') {
    return response.status(403).json({ message: 'Administrator access is required.' })
  }
  return next()
}
