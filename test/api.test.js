import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import request from 'supertest'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { createApp } from '../app.js'
import { ensureCategoriesExist } from '../controllers/categoryController.js'
import Category from '../models/Category.js'
import Order from '../models/Order.js'
import Product from '../models/Product.js'
import User from '../models/User.js'

process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-jwt-signing'
process.env.SHIPPING_FEE = '12'
process.env.FREE_SHIPPING_THRESHOLD = '150'
const testAllowedOrigins = new Set(
  (process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map(origin => origin.trim()).filter(Boolean),
)
testAllowedOrigins.add('https://bagora-online.netlify.app')
process.env.CLIENT_ORIGIN = [...testAllowedOrigins].join(',')

let database
let app
let customerToken
let adminToken
let customerId
let adminId
let product
const checkoutProof = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

function createOrderRequest({ details, items, key, token, paymentMethod = 'bank_transfer', paymentOption = 'full_payment', reference = 'TEST-ORDER-REF' }) {
  let orderRequest = request(app).post('/api/orders')
    .set('Idempotency-Key', key)
  if (token) orderRequest = orderRequest.set('Authorization', `Bearer ${token}`)
  orderRequest = orderRequest
    .field('customerDetails', JSON.stringify(details.customerDetails))
    .field('shippingAddress', JSON.stringify(details.shippingAddress))
    .field('items', JSON.stringify(items))
    .field('paymentMethod', paymentMethod)
    .field('paymentOption', paymentOption)
  if (reference) orderRequest = orderRequest.field('reference', reference)
  return orderRequest.attach('screenshot', checkoutProof, {
    filename: 'checkout-proof.png',
    contentType: 'image/png',
  })
}

before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
  await mongoose.connect(database.getUri(), { dbName: 'bagora_test' })
  await Category.init()
  await ensureCategoriesExist()
  await Order.init()
  app = createApp()
  product = await Product.create({
    slug: 'test-crossbody',
    name: 'Test Crossbody',
    description: 'A thoughtfully made test bag with room for every day.',
    price: 25,
    category: 'Crossbody Bags',
    images: ['https://images.unsplash.com/photo-1564422170194-896b89110ef8'],
    colors: ['Black'],
    stock: 10,
    rating: 4.5,
    featured: true,
  })
  await Product.create({
    slug: 'test-tote',
    name: 'Test Tote',
    description: 'A practical test tote for everyday errands and weekends away.',
    price: 75,
    category: 'Tote Bags',
    images: ['https://example.com/test-tote.jpg'],
    colors: ['Oat'],
    stock: 5,
    rating: 4.8,
  })
})

after(async () => {
  const orders = await Order.find({ 'manualPayment.screenshotPath': { $exists: true } })
    .select('+manualPayment.screenshotPath')
    .lean()
  await Promise.all(orders.map(order => fs.rm(order.manualPayment.screenshotPath, { force: true })))
  await mongoose.disconnect()
  await database?.stop()
})

test('CORS handles Netlify auth and checkout preflights with the required headers', async () => {
  const origin = 'https://bagora-online.netlify.app'
  for (const route of ['/api/auth/login', '/api/auth/register', '/api/orders']) {
    const response = await request(app)
      .options(route)
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key')
      .expect(204)

    assert.equal(response.headers['access-control-allow-origin'], origin)
    assert.match(response.headers['access-control-allow-methods'], /POST/)
    assert.equal(response.headers['access-control-allow-credentials'], undefined)
    const responseHeaders = response.headers['access-control-allow-headers'].toLowerCase().split(/,\s*/)
    assert.deepEqual(responseHeaders.sort(), ['authorization', 'content-type', 'idempotency-key'])
  }

  const configuredOrigin = (process.env.CLIENT_ORIGIN || '')
    .split(',').map(origin => origin.trim()).filter(Boolean)[0]
  assert.ok(configuredOrigin)
  const allowedResponse = await request(app)
    .options('/api/orders')
    .set('Origin', configuredOrigin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key')
    .expect(204)
  assert.equal(allowedResponse.headers['access-control-allow-origin'], configuredOrigin)

  const responseHeaders = allowedResponse.headers['access-control-allow-headers'].toLowerCase().split(/,\s*/)
  assert.deepEqual(responseHeaders.sort(), ['authorization', 'content-type', 'idempotency-key'])

  const disallowedOrigin = await request(app)
    .options('/api/orders')
    .set('Origin', 'https://untrusted.example')
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key')

  assert.ok([200, 204].includes(disallowedOrigin.status))
  assert.equal(disallowedOrigin.headers['access-control-allow-origin'], undefined)
})


test('catalog reads, searches, filters, sorts, and validates identifiers', async () => {
  const all = await request(app).get('/api/products').expect(200)
  assert.equal(all.body.products.length, 2)
  assert.equal(all.body.pagination.total, 2)
  assert.equal(all.body.pagination.page, 1)
  assert.equal(all.body.pagination.limit, 12)

  const category = await request(app).get('/api/products?category=Crossbody%20Bags').expect(200)
  assert.equal(category.body.products.length, 1)
  const featured = await request(app).get('/api/products?featured=true').expect(200)
  assert.equal(featured.body.products.length, 1)
  const paginated = await request(app).get('/api/products?page=2&limit=1').expect(200)
  assert.equal(paginated.body.products.length, 1)
  assert.equal(paginated.body.pagination.totalPages, 2)
  const filtered = await request(app)
    .get('/api/products?search=Test&sort=price-asc')
    .expect(200)
  assert.equal(filtered.body.products[0].slug, 'test-crossbody')
  assert.equal(filtered.body.products[1].slug, 'test-tote')
  await request(app).get(`/api/products/${product.id}`).expect(200)
  await request(app).get('/api/products/slug/test-crossbody').expect(200)
  await request(app).get('/api/products/slug/missing-bag').expect(404)
  await request(app).get('/api/products?category=invalid').expect(400)
  await request(app).get('/api/products?page=0').expect(400)
  await request(app).get('/api/products/not/a/product').expect(404)
})

test('registration, login, and authenticated profile never expose stored passwords', async () => {
  const invalid = await request(app)
    .post('/api/auth/register')
    .send({ name: 'A', email: 'not-an-email', password: 'short' })
    .expect(400)
  assert.ok(invalid.body.errors.length > 0)

  const registered = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Test Customer', email: 'customer@example.com', password: 'secure-password-1', role: 'admin' })
    .expect(201)
  customerToken = registered.body.token
  customerId = registered.body.user.id
  assert.equal(registered.body.user.role, 'customer')
  assert.equal(Object.hasOwn(registered.body.user, 'password'), false)

  const storedCustomer = await User.findById(customerId).select('+password')
  assert.notEqual(storedCustomer.password, 'secure-password-1')
  assert.match(storedCustomer.password, /^\$2/)

  const login = await request(app)
    .post('/api/auth/login')
    .send({ email: 'customer@example.com', password: 'secure-password-1' })
    .expect(200)
  assert.ok(login.body.token)
  await request(app).post('/api/auth/login').send({ email: 'customer@example.com', password: 'wrong-password' }).expect(401)
  await request(app).get('/api/auth/me').set('Authorization', `Bearer ${customerToken}`).expect(200)
})

test('administrator account updates require reauthentication and revoke old sessions after password changes', async () => {
  const admin = await User.create({
    name: 'Account Admin',
    email: 'account-admin@example.com',
    password: 'account-password-1',
    role: 'admin',
  })
  const login = await request(app).post('/api/auth/login')
    .send({ email: admin.email, password: 'account-password-1' }).expect(200)

  await request(app).put('/api/admin/account')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({ name: 'Customer Attempt', currentPassword: 'secure-password-1' })
    .expect(403)

  await request(app).put('/api/admin/account')
    .set('Authorization', `Bearer ${login.body.token}`)
    .send({ name: 'Changed Name', currentPassword: 'incorrect-password' })
    .expect(403)

  const profile = await request(app).put('/api/admin/account')
    .set('Authorization', `Bearer ${login.body.token}`)
    .send({
      name: 'Updated Account Admin',
      email: 'updated-admin@example.com',
      currentPassword: 'account-password-1',
      role: 'customer',
    })
    .expect(200)
  assert.equal(profile.body.user.name, 'Updated Account Admin')
  assert.equal(profile.body.user.email, 'updated-admin@example.com')
  assert.equal(profile.body.user.role, 'admin')
  assert.equal(Object.hasOwn(profile.body.user, 'password'), false)
  await request(app).get('/api/auth/me')
    .set('Authorization', `Bearer ${profile.body.token}`).expect(200)

  const password = await request(app).put('/api/admin/account')
    .set('Authorization', `Bearer ${profile.body.token}`)
    .send({ currentPassword: 'account-password-1', newPassword: 'account-password-2' })
    .expect(200)
  await request(app).get('/api/auth/me')
    .set('Authorization', `Bearer ${login.body.token}`).expect(401)
  await request(app).get('/api/auth/me')
    .set('Authorization', `Bearer ${profile.body.token}`).expect(401)
  await request(app).get('/api/auth/me')
    .set('Authorization', `Bearer ${password.body.token}`).expect(200)
  await request(app).post('/api/auth/login')
    .send({ email: 'updated-admin@example.com', password: 'account-password-1' }).expect(401)
  await request(app).post('/api/auth/login')
    .send({ email: 'updated-admin@example.com', password: 'account-password-2' }).expect(200)
})

test('product mutations require an administrator and validate product data', async () => {
  await request(app).post('/api/products').send({}).expect(401)
  await request(app).post('/api/products').set('Authorization', `Bearer ${customerToken}`).send({}).expect(403)

  const admin = await User.create({ name: 'Store Admin', email: 'admin@example.com', password: 'admin-password-1', role: 'admin' })
  adminId = admin.id
  const login = await request(app).post('/api/auth/login')
    .send({ email: admin.email, password: 'admin-password-1' }).expect(200)
  adminToken = login.body.token

  const invalid = await request(app).post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`).send({ name: 'x' }).expect(400)
  assert.ok(invalid.body.errors.length > 0)

  const created = await request(app).post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      name: 'Admin Tote',
      description: 'A useful test tote with a well considered everyday shape.',
      price: 45,
      category: 'Tote Bags',
      images: ['https://example.com/tote.jpg'],
      colors: ['Olive'],
      stock: 4,
      role: 'admin',
    }).expect(201)
  assert.equal(created.body.product.slug, 'admin-tote')
  assert.equal(created.body.product.role, undefined)

  await request(app).post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      name: 'Another Tote',
      slug: 'admin-tote',
      description: 'Another useful test tote with a considered everyday shape.',
      price: 55,
      category: 'Tote Bags',
      images: ['https://example.com/another-tote.jpg'],
      stock: 3,
    }).expect(409)

  await request(app).put(`/api/products/${created.body.product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ price: 0 }).expect(400)
  await request(app).put(`/api/products/${created.body.product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ price: 50 }).expect(200)
  await request(app).put(`/api/products/${created.body.product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).send({}).expect(400)
  await request(app).delete(`/api/products/${created.body.product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
})

test('website content is public to read, admin-only to edit, and validates homepage selections', async () => {
  const initial = await request(app).get('/api/content').expect(200)
  assert.equal(initial.body.content.home.heroTitleMain, 'Find your')
  assert.equal(initial.body.content.home.categoryIds, null)
  assert.equal(initial.body.content.about.values.length, 3)

  await request(app).put('/api/content').send(initial.body.content).expect(401)
  await request(app).put('/api/content')
    .set('Authorization', `Bearer ${customerToken}`)
    .send(initial.body.content).expect(403)

  const category = await Category.findOne({ name: 'Crossbody Bags' })
  assert.ok(category)
  const payload = JSON.parse(JSON.stringify(initial.body.content))
  payload.home.heroTitleMain = 'Carry your'
  payload.home.categoryIds = [category.id]
  payload.home.featuredProductIds = [product.id]
  payload.about.storyParagraphOne = 'A newly saved story paragraph for the BAGORA storefront.'
  payload.contact.email = 'care@example.com'

  const updated = await request(app).put('/api/content')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(payload).expect(200)
  assert.equal(updated.body.content.home.heroTitleMain, 'Carry your')
  assert.deepEqual(updated.body.content.home.categoryIds, [category.id])
  assert.deepEqual(updated.body.content.home.featuredProductIds, [product.id])
  assert.equal(updated.body.content.contact.email, 'care@example.com')

  const invalidUrl = JSON.parse(JSON.stringify(updated.body.content))
  invalidUrl.home.heroImageUrl = 'javascript:alert(1)'
  await request(app).put('/api/content')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(invalidUrl).expect(400)

  const invalidSelection = JSON.parse(JSON.stringify(updated.body.content))
  invalidSelection.home.categoryIds = ['507f1f77bcf86cd799439011']
  await request(app).put('/api/content')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(invalidSelection).expect(400)

  const persisted = await request(app).get('/api/content').expect(200)
  assert.equal(persisted.body.content.home.heroTitleMain, 'Carry your')
})

test('orders use database prices, retain pending payment, and restrict administrator routes', async () => {
  const details = {
    customerDetails: { name: 'Test Customer', email: 'customer@example.com', phone: '5551234567' },
    shippingAddress: { address: '123 Example Street', city: 'Brooklyn' },
  }
  const submitOrder = (items, key, token) => createOrderRequest({ details, items, key, token })

  await request(app).get('/api/orders/my-orders').expect(401)
  await request(app).post('/api/orders')
    .send({ ...details, items: [{ productId: product.slug, quantity: 1 }] })
    .expect(400)
  await submitOrder([{ productId: product.slug, quantity: 1 }], 'invalid-token-check-001', 'not-a-valid-token').expect(401)
  const expiredToken = jwt.sign({ sub: customerId }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: -1 })
  await submitOrder([{ productId: product.slug, quantity: 1 }], 'expired-token-check-001', expiredToken).expect(401)

  const guestResponse = await submitOrder(
    [{ productId: product.slug, quantity: 2, price: 0.01 }],
    'guest-order-attempt-0001',
  ).expect(201)
  const guestOrder = guestResponse.body.order
  assert.equal(guestOrder.user, undefined)
  assert.equal(guestOrder.products[0].price, 25)
  assert.equal(guestOrder.subtotal, 50)
  assert.equal(guestOrder.shipping, 12)
  assert.equal(guestOrder.total, 62)
  assert.equal(guestOrder.paymentStatus, 'pending')
  assert.ok(guestOrder.manualPayment.submittedAt)
  assert.equal(guestOrder.manualPayment.reference, 'TEST-ORDER-REF')
  assert.equal(Object.hasOwn(guestOrder.manualPayment, 'screenshotPath'), false)
  assert.equal(await Product.findById(product.id).then(result => result.stock), 8)

  const repeatedGuestOrder = await submitOrder(
    [{ productId: product.slug, quantity: 2, price: 0.01 }],
    'guest-order-attempt-0001',
  ).expect(200)
  assert.equal(repeatedGuestOrder.body.order._id, guestOrder._id)
  assert.equal(await Product.findById(product.id).then(result => result.stock), 8)
  await submitOrder(
    [{ productId: product.slug, quantity: 1 }],
    'guest-order-attempt-0001',
  ).expect(409)

  const registeredResponse = await submitOrder(
    [{ productId: product.id, quantity: 1 }],
    'registered-order-attempt-01',
    customerToken,
  ).expect(201)
  assert.equal(registeredResponse.body.order.user, customerId)
  assert.equal(await Product.findById(product.id).then(result => result.stock), 7)

  const freeShipping = await submitOrder(
    [{ productId: 'test-tote', quantity: 2 }],
    'free-shipping-attempt-001',
    customerToken,
  ).expect(201)
  assert.equal(freeShipping.body.order.shipping, 0)
  assert.equal(freeShipping.body.order.total, 150)
  assert.equal(await Product.findOne({ slug: 'test-tote' }).then(result => result.stock), 3)

  const secondCustomer = await request(app).post('/api/auth/register')
    .send({ name: 'Second Customer', email: 'second@example.com', password: 'secure-password-2' })
    .expect(201)
  await submitOrder(
    [{ productId: 'test-tote', quantity: 1 }],
    'second-customer-order-001',
    secondCustomer.body.token,
  ).expect(201)

  const simultaneousKey = 'simultaneous-order-attempt-01'
  const simultaneousOrders = await Promise.all([
    submitOrder([{ productId: 'test-tote', quantity: 1 }], simultaneousKey),
    submitOrder([{ productId: 'test-tote', quantity: 1 }], simultaneousKey),
  ])
  assert.ok(simultaneousOrders.every(result => [200, 201].includes(result.status)))
  assert.equal(simultaneousOrders[0].body.order._id, simultaneousOrders[1].body.order._id)
  assert.equal(await Product.findOne({ slug: 'test-tote' }).then(result => result.stock), 1)

  const competingOrders = await Promise.all([
    submitOrder([{ productId: 'test-tote', quantity: 1 }], 'competing-order-attempt-01'),
    submitOrder([{ productId: 'test-tote', quantity: 1 }], 'competing-order-attempt-02'),
  ])
  assert.deepEqual(competingOrders.map(result => result.status).sort(), [201, 409])
  assert.equal(await Product.findOne({ slug: 'test-tote' }).then(result => result.stock), 0)

  const myOrders = await request(app).get('/api/orders/my-orders')
    .set('Authorization', `Bearer ${customerToken}`).expect(200)
  assert.equal(myOrders.body.orders.length, 2)
  assert.ok(myOrders.body.orders.every(order => order.user === customerId))
  const secondCustomerOrders = await request(app).get('/api/orders/my-orders')
    .set('Authorization', `Bearer ${secondCustomer.body.token}`).expect(200)
  assert.equal(secondCustomerOrders.body.orders.length, 1)
  assert.notEqual(secondCustomerOrders.body.orders[0].user, customerId)

  const stockBeforeRollback = await Product.findById(product.id).then(result => result.stock)
  const shippingFee = process.env.SHIPPING_FEE
  process.env.SHIPPING_FEE = 'invalid'
  try {
    await submitOrder(
      [{ productId: product.slug, quantity: 1 }],
      'failed-order-attempt-001',
    ).expect(500)
  } finally {
    process.env.SHIPPING_FEE = shippingFee
  }
  assert.equal(await Product.findById(product.id).then(result => result.stock), stockBeforeRollback)

  await submitOrder([{ productId: product.slug, quantity: 99 }], 'insufficient-stock-attempt-01')
    .expect(409)
  await submitOrder([
    { productId: product.slug, quantity: 4 },
    { productId: product.id, quantity: 4 },
  ], 'duplicate-products-attempt-001').expect(409)
  assert.equal(await Product.findById(product.id).then(result => result.stock), stockBeforeRollback)
  await submitOrder([{ productId: 'missing-bag', quantity: 1 }], 'missing-product-attempt-001').expect(400)

  await request(app).get('/api/orders').expect(401)
  await request(app).get('/api/orders').set('Authorization', `Bearer ${customerToken}`).expect(403)
  const adminOrders = await request(app).get('/api/orders')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(adminOrders.body.orders.length, 6)

  const futureDelivery = new Date()
  futureDelivery.setUTCDate(futureDelivery.getUTCDate() + 3)
  const deliveryDate = futureDelivery.toISOString().slice(0, 10)
  const pastDelivery = new Date()
  pastDelivery.setUTCDate(pastDelivery.getUTCDate() - 1)
  await request(app).put(`/api/orders/${guestOrder._id}/confirm`).send({ deliveryDate }).expect(401)
  await request(app).put(`/api/orders/${guestOrder._id}/confirm`)
    .set('Authorization', `Bearer ${customerToken}`).send({ deliveryDate }).expect(403)
  await request(app).put(`/api/orders/${guestOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate: pastDelivery.toISOString().slice(0, 10) }).expect(400)
  await request(app).put(`/api/orders/${guestOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' }).expect(409)
  await request(app).put(`/api/orders/${guestOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'confirmed' }).expect(400)
  await request(app).put(`/api/orders/${guestOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(409)
  await Order.findByIdAndUpdate(guestOrder._id, { $set: { paymentStatus: 'paid' } })
  const confirmedGuestOrder = await request(app).put(`/api/orders/${guestOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)
  assert.equal(confirmedGuestOrder.body.order.orderStatus, 'confirmed')
  assert.equal(confirmedGuestOrder.body.order.deliveryDate.slice(0, 10), deliveryDate)
  await request(app).put(`/api/orders/${guestOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' }).expect(200)
  await request(app).put(`/api/orders/${guestOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'forged' }).expect(400)
  const archiveUrl = `/api/orders/${guestOrder._id}/archive`
  const archivedWhileShipped = await request(app).put(archiveUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ archived: true }).expect(200)
  assert.ok(archivedWhileShipped.body.order.archivedAt)
  await request(app).put(archiveUrl).set('Authorization', `Bearer ${adminToken}`)
    .send({ archived: false }).expect(200)
  await request(app).put(`/api/orders/${guestOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'delivered' }).expect(200)
  await request(app).put(archiveUrl).send({ archived: true }).expect(401)
  await request(app).put(archiveUrl).set('Authorization', `Bearer ${customerToken}`)
    .send({ archived: true }).expect(403)
  const archivedOrder = await request(app).put(archiveUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ archived: true }).expect(200)
  assert.ok(archivedOrder.body.order.archivedAt)
  assert.equal(archivedOrder.body.order.archivedBy, adminId)
  const activeOrders = await request(app).get('/api/orders')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(activeOrders.body.orders.some(order => order._id === guestOrder._id.toString()), false)
  const archivedOrders = await request(app).get('/api/orders?archived=true')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(archivedOrders.body.orders.some(order => order._id === guestOrder._id.toString()), true)
  const restoredOrder = await request(app).put(archiveUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ archived: false }).expect(200)
  assert.equal(restoredOrder.body.order.archivedAt, undefined)
  const restoredOrders = await request(app).get('/api/orders')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(restoredOrders.body.orders.some(order => order._id === guestOrder._id.toString()), true)
  await request(app).put('/api/orders/archive').send({ orderIds: [guestOrder._id.toString()] }).expect(401)
  await request(app).put('/api/orders/archive')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({ orderIds: [guestOrder._id.toString()] }).expect(403)
  const registeredOrderId = registeredResponse.body.order._id
  const bulkArchived = await request(app).put('/api/orders/archive')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ orderIds: [guestOrder._id.toString(), registeredOrderId] }).expect(200)
  assert.equal(bulkArchived.body.archivedCount, 2)
  const bulkArchivedOrders = await request(app).get('/api/orders?archived=true')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(bulkArchivedOrders.body.orders.some(order => order._id === guestOrder._id.toString()), true)
  assert.equal(bulkArchivedOrders.body.orders.some(order => order._id === registeredOrderId), true)
  await request(app).put(archiveUrl).set('Authorization', `Bearer ${adminToken}`)
    .send({ archived: false }).expect(200)
  await request(app).put(`/api/orders/${registeredOrderId}/archive`)
    .set('Authorization', `Bearer ${adminToken}`).send({ archived: false }).expect(200)

  await Order.findByIdAndUpdate(registeredResponse.body.order._id, { $set: { paymentStatus: 'paid' } })
  await request(app).put(`/api/orders/${registeredResponse.body.order._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)
  const customerOrdersAfterConfirmation = await request(app).get('/api/orders/my-orders')
    .set('Authorization', `Bearer ${customerToken}`).expect(200)
  const confirmedCustomerOrder = customerOrdersAfterConfirmation.body.orders
    .find(order => order._id === registeredResponse.body.order._id)
  assert.equal(confirmedCustomerOrder.orderStatus, 'confirmed')
  assert.equal(confirmedCustomerOrder.deliveryDate.slice(0, 10), deliveryDate)
})

test('checkout accepts three- and four-character addresses and an omitted payment reference', async () => {
  const testProduct = await Product.create({
    slug: 'checkout-address-validation',
    name: 'Checkout Address Test Bag',
    description: 'A bag used to verify checkout validation.',
    price: 25,
    category: 'Crossbody Bags',
    images: ['https://images.unsplash.com/photo-1564422170194-896b89110ef8'],
    colors: ['Black'],
    stock: 3,
  })
  const details = {
    customerDetails: { name: 'Checkout Customer', email: 'checkout@example.com', phone: '5551234567' },
    shippingAddress: { address: 'ABC', city: 'Brooklyn' },
  }
  const items = [{ productId: testProduct.slug, quantity: 1 }]
  const threeCharacterAddress = await createOrderRequest({
    details,
    items,
    key: 'checkout-address-three-001',
    reference: '',
  }).expect(201)
  assert.equal(threeCharacterAddress.body.order.shippingAddress.address, 'ABC')
  assert.equal(threeCharacterAddress.body.order.manualPayment.reference, undefined)
  assert.equal(threeCharacterAddress.body.order.paymentStatus, 'pending')

  const fourCharacterDetails = {
    ...details,
    shippingAddress: { ...details.shippingAddress, address: 'ABCD' },
  }
  const fourCharacterAddress = await createOrderRequest({
    details: fourCharacterDetails,
    items,
    key: 'checkout-address-four-001',
    reference: 'VALID-REFERENCE',
    paymentOption: 'half_advance_on_delivery',
  }).expect(201)
  assert.equal(fourCharacterAddress.body.order.shippingAddress.address, 'ABCD')
  assert.equal(fourCharacterAddress.body.order.manualPayment.reference, 'VALID-REFERENCE')
  assert.equal(fourCharacterAddress.body.order.paymentOption, 'half_advance_on_delivery')
  assert.equal(fourCharacterAddress.body.order.paymentStatus, 'pending')

  const twoCharacterDetails = {
    ...details,
    shippingAddress: { ...details.shippingAddress, address: 'AB' },
  }
  await createOrderRequest({
    details: twoCharacterDetails,
    items,
    key: 'checkout-address-two-001',
  }).expect(400)

  await request(app).post('/api/orders')
    .set('Idempotency-Key', 'checkout-proof-required-001')
    .field('customerDetails', JSON.stringify(details.customerDetails))
    .field('shippingAddress', JSON.stringify(details.shippingAddress))
    .field('items', JSON.stringify(items))
    .field('paymentOption', 'full_payment')
    .expect(400)

  const validationOrderKeys = [
    'checkout-address-three-001',
    'checkout-address-four-001',
  ]
  const validationOrders = await Order.find({ idempotencyKey: { $in: validationOrderKeys } })
    .select('+manualPayment.screenshotPath')
  await Promise.all(validationOrders.map(order => fs.rm(order.manualPayment.screenshotPath, { force: true })))
  await Order.deleteMany({ idempotencyKey: { $in: validationOrderKeys } })
  await Product.deleteOne({ _id: testProduct._id })
})

test('admin APIs expose real metrics and protect customer, category, and inventory data', async () => {
  await request(app).get('/api/admin/dashboard').expect(401)
  await request(app).get('/api/admin/customers').set('Authorization', `Bearer ${customerToken}`).expect(403)
  await request(app).get('/api/admin/inventory').set('Authorization', `Bearer ${customerToken}`).expect(403)
  await request(app).put(`/api/admin/inventory/${product.id}`)
    .set('Authorization', `Bearer ${customerToken}`).send({ stock: 100 }).expect(403)

  const dashboardResponse = await request(app).get('/api/admin/dashboard')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(dashboardResponse.body.summary.totalProducts, 2)
  assert.equal(dashboardResponse.body.summary.totalCustomers, 2)
  assert.equal(dashboardResponse.body.summary.totalOrders, 6)
  assert.equal(dashboardResponse.body.summary.totalRevenue, 99)
  assert.equal(dashboardResponse.body.summary.outOfStockProducts, 1)
  assert.equal(dashboardResponse.body.salesOverview.length, 7)
  assert.ok(dashboardResponse.body.recentOrders.some(order => !order.user))

  const customers = await request(app).get('/api/admin/customers')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(customers.body.customers.length, 2)
  assert.ok(customers.body.customers.every(customer => !Object.hasOwn(customer, 'password')))
  assert.ok(customers.body.customers.every(customer => !Object.hasOwn(customer, 'token')))

  const customerDetails = await request(app).get(`/api/admin/customers/${customerId}`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(customerDetails.body.customer.email, 'customer@example.com')
  assert.equal(Object.hasOwn(customerDetails.body.customer, 'password'), false)
  assert.ok(customerDetails.body.orders.length > 0)

  const createdCategory = await request(app).post('/api/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Evening Bags', image: 'https://example.com/evening.jpg' }).expect(201)
  const categoryId = createdCategory.body.category._id
  await request(app).put(`/api/products/${product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ category: 'Evening Bags' }).expect(200)
  const categoryList = await request(app).get('/api/categories').expect(200)
  assert.equal(categoryList.body.categories.find(category => category._id === categoryId).productCount, 1)
  await request(app).delete(`/api/categories/${categoryId}`)
    .set('Authorization', `Bearer ${adminToken}`).expect(409)

  await request(app).put(`/api/categories/${categoryId}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Formal Bags', image: 'https://example.com/formal.jpg' }).expect(200)
  assert.equal(await Product.findById(product.id).then(result => result.category), 'Formal Bags')
  await request(app).put(`/api/products/${product.slug}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ category: 'Handbags' }).expect(200)
  await request(app).delete(`/api/categories/${categoryId}`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  await request(app).post('/api/categories')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({ name: 'Unauthorized', image: 'https://example.com/no.jpg' }).expect(403)

  await request(app).put(`/api/admin/inventory/${product.id}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ stock: 4 }).expect(200)
  const inventory = await request(app).get('/api/admin/inventory?status=low')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(inventory.body.products.length, 1)
  assert.equal(inventory.body.products[0].stockStatus, 'low')
  await request(app).put(`/api/admin/inventory/${product.id}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ stock: 6 }).expect(200)
  assert.equal(await Product.findById(product.id).then(result => result.stock), 6)
  await request(app).put(`/api/admin/inventory/${product.id}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ stock: -1 }).expect(400)

  const filteredOrders = await request(app).get('/api/orders?orderStatus=pending&paymentStatus=pending&limit=2')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(filteredOrders.body.orders.length, 2)
  assert.ok(filteredOrders.body.orders.every(order => order.paymentStatus === 'pending'))
  const settings = await request(app).get('/api/admin/settings')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(settings.body.shipping.fee, 12)
})

test('manual payment settings preserve bank transfer and enable configured mobile money', async () => {
  const paymentSettingsUrl = '/api/orders/payment-settings'
  const adminSettingsUrl = '/api/admin/payment-settings'
  const initialSettings = await request(app).get(paymentSettingsUrl).expect(200)
  assert.equal(initialSettings.body.payment.mobileMoney.provider, '')

  const mobileProduct = await Product.create({
    slug: 'manual-payment-test-bag',
    name: 'Manual Payment Test Bag',
    description: 'A test product for manual payment method coverage.',
    price: 25,
    category: 'Crossbody Bags',
    images: ['https://example.com/manual-payment-test.jpg'],
    colors: ['Black'],
    stock: 3,
    rating: 4.5,
  })
  const orderDetails = {
    customerDetails: { name: 'Test Customer', email: 'customer@example.com', phone: '5551234567' },
    shippingAddress: { address: '123 Example Street', city: 'Brooklyn' },
    items: [{ productId: mobileProduct.slug, quantity: 1 }],
  }
  const unconfiguredAttempt = await createOrderRequest({
    details: orderDetails,
    items: orderDetails.items,
    key: 'mobile-unconfigured-attempt-01',
    paymentMethod: 'mobile_money',
  }).expect(409)
  assert.match(unconfiguredAttempt.body.message, /not configured/i)
  assert.equal(await Product.findById(mobileProduct.id).then(result => result.stock), 3)

  const payment = {
    bankName: 'Test Bank',
    accountName: 'Test Account',
    accountNumber: 'TEST-ACCOUNT-0001',
    instructions: 'Test bank transfer instructions.',
    mobileMoney: {
      provider: 'Test Mobile Provider',
      accountName: 'Test Mobile Account',
      phoneNumber: 'TEST-PHONE-0001',
      instructions: 'Test mobile money instructions.',
    },
  }
  await request(app).put(adminSettingsUrl).send(payment).expect(401)
  await request(app).put(adminSettingsUrl)
    .set('Authorization', `Bearer ${customerToken}`).send(payment).expect(403)
  const saved = await request(app).put(adminSettingsUrl)
    .set('Authorization', `Bearer ${adminToken}`).send(payment).expect(200)
  assert.equal(saved.body.payment.bankName, payment.bankName)
  assert.equal(saved.body.payment.mobileMoney.provider, payment.mobileMoney.provider)
  assert.equal(saved.body.payment.mobileMoney.phoneNumber, payment.mobileMoney.phoneNumber)

  const publicSettings = await request(app).get(paymentSettingsUrl).expect(200)
  assert.equal(publicSettings.body.payment.accountNumber, payment.accountNumber)
  assert.equal(publicSettings.body.payment.mobileMoney.instructions, payment.mobileMoney.instructions)

  await request(app).put(adminSettingsUrl).set('Authorization', `Bearer ${adminToken}`)
    .send({ ...payment, mobileMoney: { ...payment.mobileMoney, phoneNumber: '12' } }).expect(400)
  await request(app).put(adminSettingsUrl).set('Authorization', `Bearer ${adminToken}`)
    .send({
      bankName: 'Updated Test Bank',
      accountName: payment.accountName,
      accountNumber: payment.accountNumber,
      instructions: payment.instructions,
    }).expect(200)
  const preservedSettings = await request(app).get(paymentSettingsUrl).expect(200)
  assert.equal(preservedSettings.body.payment.mobileMoney.provider, payment.mobileMoney.provider)

  const bankOrder = await createOrderRequest({
    details: orderDetails,
    items: orderDetails.items,
    key: 'manual-bank-payment-test-01',
  }).expect(201)
  assert.equal(bankOrder.body.order.manualPayment.method, 'bank_transfer')
  assert.equal(bankOrder.body.order.paymentStatus, 'pending')
  assert.equal(bankOrder.body.order.orderStatus, 'pending')
  await createOrderRequest({
    details: orderDetails,
    items: orderDetails.items,
    key: 'manual-bank-payment-test-01',
    paymentMethod: 'mobile_money',
  }).expect(409)

  const mobileOnlySettings = await request(app).put(adminSettingsUrl)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      bankName: '',
      accountName: '',
      accountNumber: '',
      instructions: '',
      mobileMoney: payment.mobileMoney,
    }).expect(200)
  assert.equal(mobileOnlySettings.body.payment.bankName, '')
  assert.equal(mobileOnlySettings.body.payment.mobileMoney.provider, payment.mobileMoney.provider)

  const mobileOrder = await createOrderRequest({
    details: orderDetails,
    items: orderDetails.items,
    key: 'manual-mobile-payment-test-01',
    paymentMethod: 'mobile_money',
  }).expect(201)
  assert.equal(mobileOrder.body.order.manualPayment.method, 'mobile_money')
  assert.equal(mobileOrder.body.order.paymentStatus, 'pending')
  assert.equal(mobileOrder.body.order.orderStatus, 'pending')

  const proofUrl = `/api/orders/${mobileOrder.body.order._id}/payment-proof`
  const orderWithProof = await Order.findById(mobileOrder.body.order._id)
    .select('+manualPayment.screenshotPath')
  try {
    await request(app).get(proofUrl).expect(401)
    await request(app).get(proofUrl)
      .set('Authorization', `Bearer ${customerToken}`).expect(403)
    const viewedProof = await request(app).get(proofUrl)
      .set('Authorization', `Bearer ${adminToken}`).expect(200)
    assert.match(viewedProof.headers['content-type'], /^image\/png/)
    assert.deepEqual(viewedProof.body, checkoutProof)
  } finally {
    await fs.rm(orderWithProof.manualPayment.screenshotPath, { force: true })
  }

  await Order.findByIdAndUpdate(bankOrder.body.order._id, {
    $set: { orderStatus: 'cancelled', paymentStatus: 'paid', refundRequired: true },
  })
  await request(app).put(`/api/orders/${bankOrder.body.order._id}/payment/refund`).expect(401)
  await request(app).put(`/api/orders/${bankOrder.body.order._id}/payment/refund`)
    .set('Authorization', `Bearer ${customerToken}`).expect(403)
  const refunded = await request(app).put(`/api/orders/${bankOrder.body.order._id}/payment/refund`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(refunded.body.order.paymentStatus, 'refunded')
  assert.equal(refunded.body.order.orderStatus, 'cancelled')
  assert.equal(refunded.body.order.refundRequired, false)
})

test('full and split payment arrangements validate amounts and collect delivery balances once', async () => {
  const splitProduct = await Product.create({
    slug: 'split-payment-test',
    name: 'Split Payment Test Bag',
    description: 'A test product for payment arrangement coverage.',
    price: 10.01,
    category: 'Tote Bags',
    images: ['https://example.com/split-payment-test.jpg'],
    colors: ['Oat'],
    stock: 5,
    rating: 4.5,
  })
  const details = {
    customerDetails: { name: 'Payment Customer', email: 'payment@example.com', phone: '5551234567' },
    shippingAddress: { address: '123 Payment Street', city: 'Addis Ababa' },
    items: [{ productId: splitProduct.slug, quantity: 1 }],
  }
  const createOrder = (key, paymentOption, token) => createOrderRequest({
    details,
    items: details.items,
    key,
    token,
    paymentOption,
    reference: paymentOption === 'half_advance_on_delivery' ? '' : 'TEST-FULL-PROOF',
  })
  const futureDelivery = new Date()
  futureDelivery.setUTCDate(futureDelivery.getUTCDate() + 3)
  const deliveryDate = futureDelivery.toISOString().slice(0, 10)

  const fullOrder = (await createOrder('full-payment-arrangement-01', 'full_payment').expect(201)).body.order
  assert.equal(fullOrder.paymentOption, 'full_payment')
  assert.equal(fullOrder.total, 22.01)
  assert.equal(fullOrder.advanceAmount, 22.01)
  assert.equal(fullOrder.balanceDue, 0)
  await createOrder('full-payment-arrangement-01', 'half_advance_on_delivery').expect(409)
  const fullProofUrl = `/api/orders/${fullOrder._id}/payment-proof`
  await request(app).put(`/api/orders/${fullOrder._id}/payment/reject`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  await request(app).post(fullProofUrl)
    .field('amount', '22.00')
    .field('email', details.customerDetails.email)
    .attach('screenshot', checkoutProof, { filename: 'full-underpayment-proof.png', contentType: 'image/png' })
    .expect(409)
  await request(app).post(fullProofUrl)
    .field('amount', '22.02')
    .field('email', details.customerDetails.email)
    .attach('screenshot', checkoutProof, { filename: 'full-overpayment-proof.png', contentType: 'image/png' })
    .expect(409)
  await request(app).post(fullProofUrl)
    .field('amount', '22.011')
    .field('email', details.customerDetails.email)
    .attach('screenshot', checkoutProof, { filename: 'full-invalid-payment-proof.png', contentType: 'image/png' })
    .expect(400)
  await request(app).post(fullProofUrl)
    .field('reference', 'TEST-FULL-PROOF-RETRY')
    .field('amount', '22.01')
    .field('email', details.customerDetails.email)
    .attach('screenshot', checkoutProof, { filename: 'full-payment-retry-proof.png', contentType: 'image/png' })
    .expect(200)
  await request(app).post(fullProofUrl)
    .field('reference', 'DUPLICATE-FULL-PROOF')
    .field('amount', '22.01')
    .field('email', details.customerDetails.email)
    .attach('screenshot', checkoutProof, { filename: 'duplicate-full-payment-proof.png', contentType: 'image/png' })
    .expect(409)
  await request(app).put(`/api/orders/${fullOrder._id}/payment/approve`).expect(401)
  await request(app).put(`/api/orders/${fullOrder._id}/payment/approve`)
    .set('Authorization', `Bearer ${customerToken}`).expect(403)
  const approvedFullPayment = await request(app).put(`/api/orders/${fullOrder._id}/payment/approve`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(approvedFullPayment.body.order.paymentStatus, 'paid')
  assert.equal(approvedFullPayment.body.order.manualPayment.amountReceived, 22.01)
  await request(app).put(`/api/orders/${fullOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)

  const splitOrder = (await createOrder(
    'split-payment-arrangement-01',
    'half_advance_on_delivery',
    customerToken,
  ).expect(201)).body.order
  assert.equal(splitOrder.user, customerId)
  assert.equal(splitOrder.paymentOption, 'half_advance_on_delivery')
  assert.equal(splitOrder.total, 22.01)
  assert.equal(splitOrder.advanceAmount, 11.01)
  assert.equal(splitOrder.balanceDue, 11)
  assert.equal(Math.round((splitOrder.advanceAmount + splitOrder.balanceDue) * 100), 2201)
  await request(app).put(`/api/orders/${splitOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(409)
  const splitProofUrl = `/api/orders/${splitOrder._id}/payment-proof`
  await request(app).post(splitProofUrl)
    .set('Authorization', `Bearer ${customerToken}`)
    .field('amount', '11.00')
    .attach('screenshot', checkoutProof, { filename: 'split-wrong-amount.png', contentType: 'image/png' })
    .expect(409)
  await request(app).post(splitProofUrl)
    .set('Authorization', `Bearer ${customerToken}`)
    .field('reference', 'TEST-SPLIT-PROOF')
    .field('amount', '11.01')
    .attach('screenshot', checkoutProof, { filename: 'split-payment-proof.png', contentType: 'image/png' })
    .expect(409)
  const stillPendingSplit = await Order.findById(splitOrder._id)
  assert.equal(stillPendingSplit.paymentStatus, 'pending')
  assert.equal(stillPendingSplit.orderStatus, 'pending')
  const approvedSplitPayment = await request(app).put(`/api/orders/${splitOrder._id}/payment/approve`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(approvedSplitPayment.body.order.paymentStatus, 'partially_paid')
  assert.equal(approvedSplitPayment.body.order.orderStatus, 'pending')
  assert.equal(approvedSplitPayment.body.order.manualPayment.amountReceived, 11.01)
  assert.equal(approvedSplitPayment.body.order.balanceDue, 11)
  const partialPaymentHistory = await request(app).get('/api/orders?paymentStatus=partially_paid&search=payment@example.com')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.ok(partialPaymentHistory.body.orders.some(order => order._id === splitOrder._id))
  await request(app).put(`/api/orders/${splitOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)
  await request(app).put(`/api/orders/${splitOrder._id}/payment/delivery-collection`)
    .set('Authorization', `Bearer ${adminToken}`).send({ amount: 11 }).expect(409)
  await request(app).put(`/api/orders/${splitOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' }).expect(200)
  await request(app).put(`/api/orders/${splitOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'delivered' }).expect(200)
  const collectionUrl = `/api/orders/${splitOrder._id}/payment/delivery-collection`
  await request(app).put(collectionUrl).send({ amount: 11 }).expect(401)
  await request(app).put(collectionUrl)
    .set('Authorization', `Bearer ${customerToken}`).send({ amount: 11 }).expect(403)
  await request(app).put(collectionUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ amount: 10.99 }).expect(409)
  await request(app).put(collectionUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ amount: 11.01 }).expect(409)
  const simultaneousCollections = await Promise.all([
    request(app).put(collectionUrl).set('Authorization', `Bearer ${adminToken}`).send({ amount: 11 }),
    request(app).put(collectionUrl).set('Authorization', `Bearer ${adminToken}`).send({ amount: 11 }),
  ])
  assert.deepEqual(simultaneousCollections.map(response => response.status).sort(), [200, 409])
  const collected = simultaneousCollections.find(response => response.status === 200)
  assert.equal(collected.body.order.paymentStatus, 'paid')
  assert.equal(collected.body.order.deliveryPayment.amount, 11)
  assert.ok(collected.body.order.deliveryPayment.collectedAt)
  assert.equal(collected.body.order.deliveryPayment.collectedBy, adminId)
  const recordedCollection = await request(app).get('/api/orders?search=payment@example.com')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  const listedCollection = recordedCollection.body.orders.find(order => order._id === splitOrder._id)
  assert.equal(listedCollection.deliveryPayment.collectedBy.name, 'Store Admin')
  const fullyPaidHistory = await request(app)
    .get('/api/orders?paymentStatus=paid&paymentOption=half_advance_on_delivery&search=payment@example.com')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.deepEqual(fullyPaidHistory.body.orders.map(order => order._id), [splitOrder._id])
  await request(app).put(collectionUrl)
    .set('Authorization', `Bearer ${adminToken}`).send({ amount: 11 }).expect(409)

  const refusedOrder = (await createOrder(
    'split-payment-refusal-01',
    'half_advance_on_delivery',
  ).expect(201)).body.order
  await request(app).put(`/api/orders/${refusedOrder._id}/payment/approve`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  await request(app).put(`/api/orders/${refusedOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)
  await request(app).put(`/api/orders/${refusedOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' }).expect(200)
  const refusalUrl = `/api/orders/${refusedOrder._id}/delivery-refusal`
  await request(app).put(refusalUrl).expect(401)
  await request(app).put(refusalUrl).set('Authorization', `Bearer ${customerToken}`).expect(403)
  const stockBeforeRefusal = await Product.findById(splitProduct._id).then(result => result.stock)
  const refused = await request(app).put(refusalUrl)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(refused.body.order.orderStatus, 'delivery_refused')
  assert.equal(refused.body.order.paymentStatus, 'partially_paid')
  assert.equal(refused.body.order.refundRequired, false)
  assert.ok(refused.body.order.deliveryRefusal.recordedAt)
  assert.equal(refused.body.order.deliveryRefusal.recordedBy, adminId)
  assert.equal(await Product.findById(splitProduct._id).then(result => result.stock), stockBeforeRefusal)

  const cancelledOrder = (await createOrder(
    'split-payment-cancellation-01',
    'half_advance_on_delivery',
  ).expect(201)).body.order
  await request(app).put(`/api/orders/${cancelledOrder._id}/payment/approve`)
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  await request(app).put(`/api/orders/${cancelledOrder._id}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`).send({ deliveryDate }).expect(200)
  const stockBeforeCancellation = await Product.findById(splitProduct._id).then(result => result.stock)
  const cancelled = await request(app).put(`/api/orders/${cancelledOrder._id}/status`)
    .set('Authorization', `Bearer ${adminToken}`).send({ status: 'cancelled' }).expect(200)
  assert.equal(cancelled.body.order.paymentStatus, 'partially_paid')
  assert.equal(cancelled.body.order.refundRequired, false)
  assert.equal(await Product.findById(splitProduct._id).then(result => result.stock), stockBeforeCancellation)

  for (const orderId of [fullOrder._id, splitOrder._id, refusedOrder._id, cancelledOrder._id]) {
    const savedOrder = await Order.findById(orderId).select('+manualPayment.screenshotPath')
    await fs.rm(savedOrder.manualPayment.screenshotPath, { force: true })
  }
})

test('admins can clear order and payment history by archiving all active records', async () => {
  const activeCount = await Order.countDocuments({ archivedAt: null })
  assert.ok(activeCount > 0)
  await request(app).put('/api/orders/archive-all').expect(401)
  await request(app).put('/api/orders/archive-all')
    .set('Authorization', `Bearer ${customerToken}`).expect(403)

  const cleared = await request(app).put('/api/orders/archive-all')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.equal(cleared.body.archivedCount, activeCount)
  assert.equal(await Order.countDocuments({ archivedAt: null }), 0)

  const archived = await request(app).get('/api/orders?archived=true&limit=100')
    .set('Authorization', `Bearer ${adminToken}`).expect(200)
  assert.ok(archived.body.pagination.total >= activeCount)
  const restoredId = archived.body.orders[0]._id
  await request(app).put(`/api/orders/${restoredId}/archive`)
    .set('Authorization', `Bearer ${adminToken}`).send({ archived: false }).expect(200)
  assert.equal(await Order.countDocuments({ archivedAt: null }), 1)
  assert.ok(await Order.exists({ _id: restoredId }))
})
