import mongoose from 'mongoose'

export async function connectToDatabase(uri = process.env.MONGODB_URI) {
  if (!uri) throw new Error('MONGODB_URI is required to start the API server.')
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 })
  console.log(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`)
  return mongoose.connection
}
