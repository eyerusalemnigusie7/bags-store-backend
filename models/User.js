import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
  email: { type: String, required: true, trim: true, lowercase: true, unique: true, maxlength: 254 },
  password: { type: String, required: true, select: false, minlength: 8, maxlength: 72 },
  role: { type: String, enum: ['customer', 'admin'], default: 'customer' },
  tokenVersion: { type: Number, default: 0, min: 0 },
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false })

userSchema.pre('save', async function hashPassword() {
  if (!this.isModified('password')) return
  this.password = await bcrypt.hash(this.password, 12)
})

userSchema.methods.comparePassword = function comparePassword(password) {
  return bcrypt.compare(password, this.password)
}

export default mongoose.model('User', userSchema)
