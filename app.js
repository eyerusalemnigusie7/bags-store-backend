import cors from 'cors'
import express from 'express'
import mongoose from 'mongoose'
import errorMiddleware from './middleware/errorMiddleware.js'
import { registerAuthRoutes } from './routes/authRoutes.js'
import { registerCategoryRoutes } from './routes/categoryRoutes.js'
import { registerOrderRoutes } from './routes/orderRoutes.js'
import { registerProductRoutes } from './routes/productRoutes.js'
import { registerAdminRoutes } from './routes/adminRoutes.js'
import { registerContentRoutes } from './routes/contentRoutes.js'

export function createApp() {
  const app = express()
  const allowedOrigins = new Set([
    ...(process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',').map(origin => origin.trim()).filter(Boolean),
    'https://bagora-online.netlify.app',
  ])
  const corsOptions = {
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: false,
    optionsSuccessStatus: 204,
  }

  app.disable('x-powered-by')
  app.use(cors(corsOptions))
  app.options('/api/*', cors(corsOptions))
  app.use(express.json({ limit: '100kb' }))
  app.get('/api/health', (request, response) => response.json({
    status: 'ok',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  }))
  app.use('/api/products', registerProductRoutes(express.Router()))
  app.use('/api/categories', registerCategoryRoutes(express.Router()))
  app.use('/api/auth', registerAuthRoutes(express.Router()))
  app.use('/api/orders', registerOrderRoutes(express.Router()))
  app.use('/api/content', registerContentRoutes(express.Router()))
  app.use('/api/admin', registerAdminRoutes(express.Router()))
  app.use((request, response) => response.status(404).json({ message: 'That API route does not exist.' }))
  app.use(errorMiddleware)
  return app
}
