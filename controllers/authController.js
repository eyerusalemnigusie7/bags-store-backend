import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import User from '../models/User.js'
import { getJwtSecret } from '../config/settings.js'

function createToken(user) {
  return jwt.sign({ sub: user.id, tokenVersion: user.tokenVersion ?? 0 }, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  })
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt }
}

export async function register(request, response) {
  const user = await User.create({
    name: request.body.name,
    email: request.body.email,
    password: request.body.password,
  })
  return response.status(201).json({ token: createToken(user), user: publicUser(user) })
}

export async function login(request, response) {
  const user = await User.findOne({ email: request.body.email }).select('+password')
  if (!user || !(await bcrypt.compare(request.body.password, user.password))) {
    return response.status(401).json({ message: 'Email or password is incorrect.' })
  }
  return response.json({ token: createToken(user), user: publicUser(user) })
}

export async function getCurrentUser(request, response) {
  return response.json({ user: publicUser(request.user) })
}

export async function updateCurrentUser(request, response) {
  const user = await User.findById(request.user.id).select('+password')
  if (!user) return response.status(401).json({ message: 'This account is no longer available.' })
  if (!(await bcrypt.compare(request.body.currentPassword, user.password))) {
    return response.status(403).json({ message: 'Your current password is incorrect.' })
  }

  if (request.body.name !== undefined) user.name = request.body.name
  if (request.body.email !== undefined) user.email = request.body.email
  if (request.body.newPassword !== undefined) {
    user.password = request.body.newPassword
    user.tokenVersion = (user.tokenVersion ?? 0) + 1
  }

  await user.save()
  return response.json({ token: createToken(user), user: publicUser(user) })
}
