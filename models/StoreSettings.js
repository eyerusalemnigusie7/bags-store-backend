import mongoose from 'mongoose'

const storeSettingsSchema = new mongoose.Schema({
  singleton: { type: String, default: 'bagora', immutable: true },
  bankName: { type: String, required: true, trim: true, maxlength: 120, default: '' },
  accountName: { type: String, required: true, trim: true, maxlength: 120, default: '' },
  accountNumber: { type: String, required: true, trim: true, maxlength: 120, default: '' },
  instructions: { type: String, trim: true, maxlength: 500, default: 'Upload a clear screenshot after completing the bank transfer.' },
}, { timestamps: true, versionKey: false })

storeSettingsSchema.index({ singleton: 1 }, { unique: true })

export default mongoose.model('StoreSettings', storeSettingsSchema)
