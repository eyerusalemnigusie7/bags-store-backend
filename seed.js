import './config/loadEnv.js'
import mongoose from 'mongoose'
import { products } from './data/products.js'
import { connectToDatabase } from './config/db.js'
import { ensureCategoriesExist } from './controllers/categoryController.js'
import Category from './models/Category.js'
import Product from './models/Product.js'
import User from './models/User.js'

try {
  await connectToDatabase()
  await Category.init()
  await ensureCategoriesExist()
  await Product.bulkWrite(products.map(product => ({
    updateOne: {
      filter: { slug: product.id },
      update: {
        $setOnInsert: {
          slug: product.id,
          name: product.name,
          description: product.description,
          price: product.price,
          category: product.category,
          images: [product.image],
          colors: product.colors,
          stock: 100,
          rating: product.rating,
          featured: product.featured,
          isNewArrival: product.isNew,
        },
      },
      upsert: true,
    },
  })))
  console.log(`Seeded ${products.length} catalog entries (existing products are left unchanged).`)

  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (email || password) {
    if (!email || !password || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
      throw new Error('Set a valid ADMIN_EMAIL and an ADMIN_PASSWORD between 12 and 72 bytes to create an administrator.')
    }
    const user = await User.findOne({ email: email.toLowerCase() }).select('+password')
    if (user) {
      user.role = 'admin'
      user.password = password
      await user.save()
    } else {
      await User.create({ name: 'BAGORA Admin', email, password, role: 'admin' })
    }
    console.log(`Administrator account ready for ${email.toLowerCase()}.`)
  }
} catch (error) {
  console.error('Database seeding failed:', error.message)
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}
