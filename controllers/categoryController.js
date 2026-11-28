import mongoose from 'mongoose'
import Category from '../models/Category.js'
import Product, { PRODUCT_CATEGORIES } from '../models/Product.js'

function makeSlug(value) {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)
}

export async function ensureCategoriesExist() {
  const productCategories = await Product.distinct('category')
  const names = new Set([...PRODUCT_CATEGORIES, ...productCategories])
  await Promise.all([...names].map(name => Category.updateOne(
    { name },
    { $setOnInsert: { name, slug: makeSlug(name), image: '' } },
    { upsert: true },
  )))
}

export async function listCategories(request, response) {
  const categories = await Category.aggregate([
    {
      $lookup: {
        from: Product.collection.name,
        localField: 'name',
        foreignField: 'category',
        as: 'products',
      },
    },
    { $addFields: { productCount: { $size: '$products' } } },
    { $project: { products: 0 } },
    { $sort: { name: 1 } },
  ])
  return response.json({ categories })
}

export async function createCategory(request, response) {
  const name = request.body.name.trim()
  const slug = makeSlug(name)
  if (!slug) return response.status(400).json({ message: 'Category name must contain letters or numbers.' })
  const category = await Category.create({ name, slug, image: request.body.image })
  return response.status(201).json({ category: { ...category.toObject(), productCount: 0 } })
}

export async function updateCategory(request, response) {
  const session = await mongoose.startSession()
  let updatedCategory
  let categoryError

  try {
    await session.withTransaction(async () => {
      const category = await Category.findById(request.params.id).session(session)
      if (!category) {
        categoryError = { status: 404, message: 'We could not find that category.' }
        return
      }

      const previousName = category.name
      const name = request.body.name.trim()
      const slug = makeSlug(name)
      if (!slug) {
        categoryError = { status: 400, message: 'Category name must contain letters or numbers.' }
        return
      }

      if (name !== previousName) {
        await Product.updateMany({ category: previousName }, { $set: { category: name } }, { session })
      }
      category.name = name
      category.slug = slug
      category.image = request.body.image
      await category.save({ session })
      updatedCategory = category
    })
  } finally {
    await session.endSession()
  }

  if (categoryError) return response.status(categoryError.status).json({ message: categoryError.message })
  const productCount = await Product.countDocuments({ category: updatedCategory.name })
  return response.json({ category: { ...updatedCategory.toObject(), productCount } })
}

export async function deleteCategory(request, response) {
  const category = await Category.findById(request.params.id)
  if (!category) return response.status(404).json({ message: 'We could not find that category.' })
  const productCount = await Product.countDocuments({ category: category.name })
  if (productCount > 0) {
    return response.status(409).json({ message: 'Reassign this category’s products before deleting it.' })
  }
  await category.deleteOne()
  return response.json({ message: 'Category deleted.' })
}
