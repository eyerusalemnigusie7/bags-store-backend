import Order from '../models/Order.js'
import Product from '../models/Product.js'
import StoreSettings from '../models/StoreSettings.js'
import User from '../models/User.js'
import { getLowStockThreshold, getShippingSettings } from '../config/settings.js'

const DAY_MS = 24 * 60 * 60 * 1000
const ORDER_STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'delivery_refused', 'cancelled']

function paymentDetails(settings) {
  return {
    bankName: settings?.bankName || '',
    accountName: settings?.accountName || '',
    accountNumber: settings?.accountNumber || '',
    instructions: settings?.instructions || '',
    mobileMoney: {
      provider: settings?.mobileMoney?.provider || '',
      accountName: settings?.mobileMoney?.accountName || '',
      phoneNumber: settings?.mobileMoney?.phoneNumber || '',
      instructions: settings?.mobileMoney?.instructions || '',
    },
  }
}

function dayKey(date) {
  return date.toISOString().slice(0, 10)
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export async function getDashboard(request, response) {
  const lowStockThreshold = getLowStockThreshold()
  const start = new Date()
  start.setUTCHours(0, 0, 0, 0)
  start.setTime(start.getTime() - 6 * DAY_MS)

  const [
    totalOrders,
    totalCustomers,
    totalProducts,
    pendingOrders,
    outOfStockProducts,
    lowStockProducts,
    revenueRows,
    recentOrders,
    salesRows,
    statusRows,
    bestSellingProducts,
  ] = await Promise.all([
    Order.countDocuments(),
    User.countDocuments({ role: 'customer' }),
    Product.countDocuments(),
    Order.countDocuments({ orderStatus: 'pending' }),
    Product.countDocuments({ stock: 0 }),
    Product.countDocuments({ stock: { $gt: 0, $lte: lowStockThreshold } }),
    Order.aggregate([
      { $match: { paymentStatus: 'paid', orderStatus: { $ne: 'cancelled' } } },
      { $group: { _id: null, total: { $sum: '$total' } } },
    ]),
    Order.find().populate('user', 'name email').sort({ createdAt: -1 }).limit(8).lean(),
    Order.aggregate([
      { $match: { createdAt: { $gte: start }, paymentStatus: 'paid', orderStatus: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
          revenue: { $sum: '$total' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Order.aggregate([{ $group: { _id: '$orderStatus', count: { $sum: 1 } } }]),
    Order.aggregate([
      { $match: { orderStatus: { $ne: 'cancelled' } } },
      { $unwind: '$products' },
      {
        $group: {
          _id: '$products.product',
          name: { $first: '$products.name' },
          image: { $first: '$products.image' },
          unitsSold: { $sum: '$products.quantity' },
          orderValue: { $sum: { $multiply: ['$products.price', '$products.quantity'] } },
        },
      },
      { $sort: { unitsSold: -1, name: 1 } },
      { $limit: 5 },
    ]),
  ])

  const revenueByDay = new Map(salesRows.map(row => [row._id, row.revenue]))
  const salesOverview = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start.getTime() + index * DAY_MS)
    const dateKey = dayKey(date)
    return { date: dateKey, revenue: revenueByDay.get(dateKey) || 0 }
  })
  const statusSummary = Object.fromEntries(ORDER_STATUSES.map(status => [status, 0]))
  for (const row of statusRows) statusSummary[row._id] = row.count

  return response.json({
    summary: {
      totalRevenue: revenueRows[0]?.total || 0,
      totalOrders,
      totalCustomers,
      totalProducts,
      pendingOrders,
      lowStockProducts,
      outOfStockProducts,
    },
    salesOverview,
    statusSummary,
    recentOrders,
    bestSellingProducts,
    lowStockThreshold,
  })
}

export async function listCustomers(request, response) {
  const page = request.query.page || 1
  const limit = request.query.limit || 20
  const skip = (page - 1) * limit
  const filter = { role: 'customer' }
  if (request.query.search) {
    const search = new RegExp(escapeRegex(request.query.search.trim()), 'i')
    filter.$or = [{ name: search }, { email: search }]
  }

  const [customers, total] = await Promise.all([
    User.find(filter).select('name email role createdAt').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ])
  const ids = customers.map(customer => customer._id)
  const orderSummaries = ids.length ? await Order.aggregate([
    { $match: { user: { $in: ids } } },
    {
      $group: {
        _id: '$user',
        orderCount: { $sum: 1 },
        orderValue: { $sum: { $cond: [{ $ne: ['$orderStatus', 'cancelled'] }, '$total', 0] } },
      },
    },
  ]) : []
  const summaryByUser = new Map(orderSummaries.map(summary => [summary._id.toString(), summary]))
  const result = customers.map(customer => ({
    ...customer,
    orderCount: summaryByUser.get(customer._id.toString())?.orderCount || 0,
    orderValue: summaryByUser.get(customer._id.toString())?.orderValue || 0,
  }))

  return response.json({
    customers: result,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  })
}

export async function getCustomerDetails(request, response) {
  const customer = await User.findOne({ _id: request.params.id, role: 'customer' })
    .select('name email role createdAt').lean()
  if (!customer) return response.status(404).json({ message: 'We could not find that customer.' })

  const orders = await Order.find({ user: customer._id }).sort({ createdAt: -1 }).lean()
  return response.json({
    customer: {
      ...customer,
      orderCount: orders.length,
      orderValue: orders.reduce((sum, order) => sum + (order.orderStatus === 'cancelled' ? 0 : order.total), 0),
    },
    orders,
  })
}

export async function listInventory(request, response) {
  const page = request.query.page || 1
  const limit = request.query.limit || 20
  const skip = (page - 1) * limit
  const lowStockThreshold = getLowStockThreshold()
  const filter = {}

  if (request.query.category) filter.category = request.query.category
  if (request.query.search) filter.name = new RegExp(escapeRegex(request.query.search.trim()), 'i')
  if (request.query.status === 'low') filter.stock = { $gt: 0, $lte: lowStockThreshold }
  if (request.query.status === 'out') filter.stock = 0
  if (request.query.status === 'in-stock') filter.stock = { $gt: lowStockThreshold }

  const [products, total] = await Promise.all([
    Product.find(filter).sort({ stock: 1, name: 1 }).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ])
  return response.json({
    products: products.map(product => ({
      ...product,
      stockStatus: product.stock === 0 ? 'out' : product.stock <= lowStockThreshold ? 'low' : 'in-stock',
    })),
    lowStockThreshold,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  })
}

export async function updateInventory(request, response) {
  const product = await Product.findByIdAndUpdate(
    request.params.id,
    { $set: { stock: request.body.stock } },
    { new: true, runValidators: true },
  )
  if (!product) return response.status(404).json({ message: 'We could not find that product.' })
  return response.json({ product })
}

export async function getAdminSettings(request, response) {
  const payment = await StoreSettings.findOne({ singleton: 'bagora' }).lean()
  return response.json({
    shipping: getShippingSettings(),
    lowStockThreshold: getLowStockThreshold(),
    imageManagement: 'Product and category images are managed with HTTP(S) image URLs.',
    payment: paymentDetails(payment),
  })
}

export async function getPaymentSettings(request, response) {
  const settings = await StoreSettings.findOne({ singleton: 'bagora' }).lean()
  return response.json({ payment: paymentDetails(settings) })
}

export async function updatePaymentSettings(request, response) {
  const updates = {
    bankName: request.body.bankName,
    accountName: request.body.accountName,
    accountNumber: request.body.accountNumber,
    instructions: request.body.instructions,
  }
  if (request.body.mobileMoney) {
    updates['mobileMoney.provider'] = request.body.mobileMoney.provider || ''
    updates['mobileMoney.accountName'] = request.body.mobileMoney.accountName || ''
    updates['mobileMoney.phoneNumber'] = request.body.mobileMoney.phoneNumber || ''
    updates['mobileMoney.instructions'] = request.body.mobileMoney.instructions || ''
  }
  const settings = await StoreSettings.findOneAndUpdate(
    { singleton: 'bagora' },
    { $set: updates },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  )
  return response.json({ payment: paymentDetails(settings) })
}
