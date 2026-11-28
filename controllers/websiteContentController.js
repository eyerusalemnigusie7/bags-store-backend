import Category from '../models/Category.js'
import Product from '../models/Product.js'
import WebsiteContent from '../models/WebsiteContent.js'
import defaultSiteContent from '../config/defaultSiteContent.js'

function normalizeContent(saved = {}) {
  return {
    home: {
      ...defaultSiteContent.home,
      ...saved.home,
      categoryIds: Array.isArray(saved.home?.categoryIds) ? saved.home.categoryIds.map(String) : null,
      featuredProductIds: Array.isArray(saved.home?.featuredProductIds) ? saved.home.featuredProductIds.map(String) : null,
    },
    about: {
      ...defaultSiteContent.about,
      ...saved.about,
      values: Array.isArray(saved.about?.values) ? saved.about.values : defaultSiteContent.about.values,
    },
    contact: {
      ...defaultSiteContent.contact,
      ...saved.contact,
      topics: Array.isArray(saved.contact?.topics) ? saved.contact.topics : defaultSiteContent.contact.topics,
    },
  }
}

export async function getWebsiteContent(request, response) {
  const savedContent = await WebsiteContent.findById('bagora').lean()
  return response.json({ content: normalizeContent(savedContent || {}) })
}

export async function updateWebsiteContent(request, response) {
  const { home, about, contact } = request.body
  const [categoryCount, productCount] = await Promise.all([
    Category.countDocuments({ _id: { $in: home.categoryIds } }),
    Product.countDocuments({ _id: { $in: home.featuredProductIds } }),
  ])
  if (categoryCount !== home.categoryIds.length) {
    return response.status(400).json({ message: 'Choose categories that still exist in the store.' })
  }
  if (productCount !== home.featuredProductIds.length) {
    return response.status(400).json({ message: 'Choose products that still exist in the store.' })
  }

  const savedContent = await WebsiteContent.findByIdAndUpdate(
    'bagora',
    { $set: { home, about, contact } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean()
  return response.json({ message: 'Website content saved.', content: normalizeContent(savedContent) })
}
