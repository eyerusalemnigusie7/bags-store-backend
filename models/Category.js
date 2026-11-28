import mongoose from 'mongoose'

const categorySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
  slug: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 80 },
  image: { type: String, trim: true, maxlength: 2048, default: '' },
}, { timestamps: true, versionKey: false })

categorySchema.index({ name: 1 }, { unique: true })

export default mongoose.model('Category', categorySchema)
