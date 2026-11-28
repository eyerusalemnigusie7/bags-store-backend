import './config/loadEnv.js'
import { createApp } from './app.js'
import { connectToDatabase } from './config/db.js'
import { getJwtSecret } from './config/settings.js'
import { ensureCategoriesExist } from './controllers/categoryController.js'
import Category from './models/Category.js'
import Order from './models/Order.js'
import { retryFailedAcceptanceEmails } from './controllers/orderController.js'

try {
  const port = Number(process.env.PORT || 5000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.')
  getJwtSecret()
  await connectToDatabase()
  await Category.init()
  await ensureCategoriesExist()
  await Order.init()
  const server = createApp().listen(port, () => console.log(`BAGORA API listening on http://localhost:${port}`))
  setInterval(() => {
    retryFailedAcceptanceEmails().catch(error => console.error('Email retry failed:', error.message))
  }, 5 * 60 * 1000).unref()
  server.on('error', error => {
    console.error('The API server could not start:', error)
    process.exitCode = 1
  })
} catch (error) {
  console.error('The API server could not start:', error.message)
  process.exitCode = 1
}
