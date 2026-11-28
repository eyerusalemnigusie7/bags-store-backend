import mongoose from 'mongoose'

const storeSettingsSchema = new mongoose.Schema({
  singleton: { type: String, default: 'bagora', immutable: true },
  bankName: { type: String, trim: true, maxlength: 120, default: '' },
  accountName: { type: String, trim: true, maxlength: 120, default: '' },
  accountNumber: { type: String, trim: true, maxlength: 120, default: '' },
  instructions: { type: String, trim: true, maxlength: 500, default: 'Upload a clear screenshot after completing the bank transfer.' },
  mobileMoney: {
    provider: { type: String, trim: true, maxlength: 80, default: '' },
    accountName: { type: String, trim: true, maxlength: 120, default: '' },
    phoneNumber: { type: String, trim: true, maxlength: 30, default: '' },
    instructions: { type: String, trim: true, maxlength: 500, default: '' },
  },
}, { timestamps: true, versionKey: false })

storeSettingsSchema.index({ singleton: 1 }, { unique: true })

export default mongoose.model('StoreSettings', storeSettingsSchema)
