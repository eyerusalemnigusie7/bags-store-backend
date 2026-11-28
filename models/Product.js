import mongoose from 'mongoose'
import Category from './Category.js'

export const PRODUCT_CATEGORIES = [
  'Handbags',
  'Tote Bags',
  'Backpacks',
  'Shoulder Bags',
  'Crossbody Bags',
  'Travel Bags',
]

const productSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 120 },
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
  description: { type: String, required: true, trim: true, minlength: 10, maxlength: 2000 },
  price: { type: Number, required: true, min: 0.01, max: 1000000 },
  category: {
    type: String,
    required: true,
    trim: true,
    validate: {
      validator: async category => Boolean(await Category.exists({ name: category })),
      message: 'Choose a supported product category.',
    },
  },
  images: {
    type: [{ type: String, trim: true, maxlength: 2048 }],
    required: true,
    validate: {
      validator: images => images.length > 0 && images.every(image => /^https?:\/\//i.test(image)),
      message: 'At least one valid HTTP(S) product image URL is required.',
    },
  },
  colors: { type: [{ type: String, trim: true, maxlength: 40 }], default: [] },
  stock: { type: Number, required: true, min: 0, max: 100000 },
  rating: { type: Number, min: 0, max: 5, default: 0 },
  featured: { type: Boolean, default: false },
  isNewArrival: { type: Boolean, default: false },
}, { timestamps: { createdAt: true, updatedAt: true }, versionKey: false })

productSchema.index({ category: 1, price: 1 })
productSchema.index({ name: 'text', description: 'text' })

export default mongoose.model('Product', productSchema)
