import mongoose from 'mongoose'
import Product from '../models/Product.js'

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const editableFields = ['slug', 'name', 'description', 'price', 'category', 'images', 'colors', 'stock', 'rating', 'featured', 'isNewArrival']

function findByIdentifier(identifier) {
  const clauses = [{ slug: identifier }]
  if (mongoose.isValidObjectId(identifier)) clauses.push({ _id: identifier })
  return Product.findOne({ $or: clauses })
}

function makeSlug(name) {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120)
}

export async function listProducts(request, response) {
  const filter = {}
  if (request.query.category) filter.category = request.query.category
  if (request.query.featured !== undefined) filter.featured = request.query.featured
  if (request.query.search) {
    const search = escapeRegex(request.query.search.trim())
    if (search) filter.$or = [{ name: new RegExp(search, 'i') }, { description: new RegExp(search, 'i') }]
  }

  const sortBy = {
    'price-asc': { price: 1, _id: 1 },
    'price-desc': { price: -1, _id: 1 },
    newest: { createdAt: -1, _id: 1 },
    rating: { rating: -1, createdAt: -1 },
  }[request.query.sort] || { createdAt: -1, _id: 1 }
  const page = request.query.page || 1
  const limit = request.query.limit || 12
  const skip = (page - 1) * limit
  const [products, total] = await Promise.all([
    Product.find(filter).sort(sortBy).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ])
  return response.json({
    products,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  })
}

export async function getProduct(request, response) {
  const product = await findByIdentifier(request.params.id).lean()
  if (!product) return response.status(404).json({ message: 'We could not find that product.' })
  return response.json({ product })
}

export async function getProductBySlug(request, response) {
  const product = await Product.findOne({ slug: request.params.slug }).lean()
  if (!product) return response.status(404).json({ message: 'We could not find that product.' })
  return response.json({ product })
}

export async function createProduct(request, response) {
  const data = Object.fromEntries(editableFields
    .filter(field => request.body[field] !== undefined)
    .map(field => [field, request.body[field]]))
  data.slug = request.body.slug ? makeSlug(request.body.slug) : makeSlug(data.name)
  if (!data.slug) return response.status(400).json({ message: 'Product name must contain letters or numbers.' })
  const product = await Product.create(data)
  return response.status(201).json({ product })
}

export async function updateProduct(request, response) {
  const data = Object.fromEntries(editableFields
    .filter(field => request.body[field] !== undefined)
    .map(field => [field, request.body[field]]))
  if (data.name && request.body.slug === undefined) data.slug = makeSlug(data.name)
  const product = await findByIdentifier(request.params.id)
  if (!product) return response.status(404).json({ message: 'We could not find that product.' })
  Object.assign(product, data)
  await product.save()
  return response.json({ product })
}

export async function deleteProduct(request, response) {
  const product = await findByIdentifier(request.params.id)
  if (!product) return response.status(404).json({ message: 'We could not find that product.' })
  await product.deleteOne()
  return response.json({ message: 'Product deleted.' })
}
