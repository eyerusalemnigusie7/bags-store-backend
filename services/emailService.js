import nodemailer from 'nodemailer'

function getTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  })
}

export async function sendOrderAcceptedEmail(order) {
  const transport = getTransport()
  if (!transport) throw new Error('SMTP is not configured.')
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER
  const contact = process.env.BAGORA_CONTACT_EMAIL || from
  const deliveryDate = new Date(order.deliveryDate).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const products = order.products.map(item => `${item.name} × ${item.quantity}`).join('\n')
  const isSplitPayment = order.paymentOption === 'half_advance_on_delivery'
  const advanceAmount = Number(order.advanceAmount ?? order.total)
  const balanceDue = Number(order.balanceDue || 0)
  await transport.sendMail({
    from,
    to: order.customerDetails.email,
    subject: 'Your BAGORA Order Has Been Accepted!',
    text: [
      'Thank you for shopping with BAGORA!',
      '',
      'Your order has been reviewed and accepted by our team.',
      'Your order is now confirmed.',
      '',
      `Order number: ${{order._id}}`,
      `Customer: ${order.customerDetails.name}`,
      '',
      'Ordered products:',
      products,
      '',
      `Total amount: ETB ${Number(order.total).toFixed(2)}`,
      `Payment option: ${isSplitPayment ? '50% Advance + 50% on Delivery' : 'Full Payment'}`,
      isSplitPayment
        ? `50% advance payment: ETB ${advanceAmount.toFixed(2)} (reviewed and approved).`
        : `Pay 100% of your order total in advance. Amount received: ETB ${advanceAmount.toFixed(2)} (reviewed and approved).`,
      ...(isSplitPayment ? [
        `Remaining 50% payable upon delivery: ETB ${balanceDue.toFixed(2)}.`,
        'Pay 50% in advance and the remaining 50% when your order arrives.',
      ] : []),
      `Delivery address: ${order.shippingAddress.address}, ${order.shippingAddress.city}`,
      `Expected delivery date: ${deliveryDate}`,
      '',
      `BAGORA contact: ${contact}`,
      '',
      'Thank you for choosing BAGORA.',
    ].join('\n'),
  })
}
